import {
  AlertTriangle, CheckCircle2, ChevronLeft, ChevronRight, ChevronsLeft, Cloud, ExternalLink, Eye, EyeOff, Globe,
  HelpCircle, ImageOff, Images, RefreshCw, RotateCcw, Search, Trash2, X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Drawer, EmptyState, PageHeader, Spinner, useSelection } from "../components/ui.jsx";
import { useAuth } from "../context/AuthContext.jsx";
import { useUi } from "../context/UiContext.jsx";
import { useDebounced, useFetch } from "../hooks/useFetch.js";
import { clean, useQueryState } from "../hooks/useQueryState.js";
import { api, apiError, SITE_URL } from "../lib/api.js";
import { fmtBytes, fmtDateTime, fmtNumber, timeAgo } from "../lib/format.js";

// S3 photo library: the images of the bucket's Combined_Photos/ folder, read live from S3 (nothing about them is
// stored in the database), 20 a page in file-name order with Next / Previous. Admins show photos on the website's
// /photos page (a copy goes to the website folder), move them to trash and back, or delete them for good.

const DEFAULTS = { set: "all", q: "", after: "" };
const PAGE_SIZE = 20;
const TABS = [
  { key: "all", label: "All photos", icon: Images },
  { key: "website", label: "On website", icon: Globe },
  { key: "trash", label: "Trash", icon: Trash2 },
];
// The server takes 200 names per request; a larger selection is sent in turns
const CHUNK = 200;
const MAX_SELECTED = 1000;

const ACTIONS = {
  show: { url: "/admin/s3-library/website", body: { on_website: true }, done: "shown on the website" },
  hide: { url: "/admin/s3-library/website", body: { on_website: false }, done: "removed from the website" },
  unpublish: { url: "/admin/s3-library/website/remove", done: "removed from the website" },
  trash: { url: "/admin/s3-library/trash", done: "moved to trash" },
  restore: { url: "/admin/s3-library/restore", done: "restored" },
  delete: { url: "/admin/s3-library/delete", done: "deleted permanently" },
};

export default function S3Library() {
  const { toast, confirm } = useUi();
  const { hasPermission } = useAuth();
  const canWrite = hasPermission("s3_library", "write");
  const canDelete = hasPermission("s3_library", "delete");

  const [f, setF] = useQueryState(DEFAULTS);
  const isTrash = f.set === "trash";
  const isWebsite = f.set === "website";
  const canSelect = isTrash ? canDelete : isWebsite ? canWrite : canWrite || canDelete;

  // The positions of the pages before this one, so Previous can go back (S3 only lists forwards). Lost on a reload:
  // the page then offers First page instead.
  const [trail, setTrail] = useState([]);
  const pageKnown = !f.after || trail.length > 0;

  const [search, setSearch] = useState(f.q);
  const debouncedQ = useDebounced(search, 400);
  useEffect(() => {
    if (debouncedQ !== f.q) {
      setTrail([]);
      setF({ q: debouncedQ, after: "" });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedQ]);

  const selection = useSelection({ set: f.set, q: f.q });
  const { data, loading, error, reload } = useFetch("/admin/s3-library", clean({ ...f, q: isWebsite ? "" : f.q, limit: String(PAGE_SIZE) }));
  const rows = data?.data ?? [];
  const meta = data?.meta;

  const [busy, setBusy] = useState(null); // { action, done, total } while an action runs
  const [failures, setFailures] = useState([]);
  const [preview, setPreview] = useState(null);

  const pageIds = rows.map((r) => r.id);
  const allPageSelected = pageIds.length > 0 && pageIds.every((id) => selection.selected.has(id));

  function switchTab(set) {
    setTrail([]);
    setFailures([]);
    setF({ set, after: "" });
  }
  function goNext() {
    setTrail((t) => [...t, f.after]);
    setF({ after: meta.next });
  }
  function goPrevious() {
    setTrail((t) => t.slice(0, -1));
    setF({ after: trail.at(-1) ?? "" });
  }
  function goFirst() {
    setTrail([]);
    setF({ after: "" });
  }

  function toggle(id) {
    if (!selection.selected.has(id) && selection.selected.size >= MAX_SELECTED) {
      toast(`At most ${fmtNumber(MAX_SELECTED)} photos can be selected at a time`, "error");
      return;
    }
    selection.onToggle(id);
  }
  function togglePage() {
    if (!allPageSelected && selection.selected.size + pageIds.filter((id) => !selection.selected.has(id)).length > MAX_SELECTED) {
      toast(`At most ${fmtNumber(MAX_SELECTED)} photos can be selected at a time`, "error");
      return;
    }
    selection.onToggleAll(pageIds, !allPageSelected);
  }

  async function run(action, ids) {
    if (!ids.length || busy) return;
    const n = fmtNumber(ids.length);
    const one = ids.length === 1;
    const plural = one ? "photo" : "photos";
    const ask = {
      show: !one && { title: `Show ${n} ${plural} on the website?`, message: "A copy of each goes to the website folder in S3. They appear on the website's Photos page, smallest first.", confirmLabel: "Show on website", tone: "success" },
      hide: !one && { title: `Remove ${n} ${plural} from the website?`, message: "Their website copies are deleted. The photos stay in the Combined_Photos folder and can be shown again later.", confirmLabel: "Remove from website", tone: "primary" },
      unpublish: !one && { title: `Remove ${n} ${plural} from the website?`, message: "Their website copies are deleted. The photos themselves stay in the Combined_Photos folder.", confirmLabel: "Remove from website", tone: "primary" },
      trash: { title: `Move ${n} ${plural} to trash?`, message: <>The {plural} {one ? "leaves" : "leave"} the website and the <code>Combined_Photos</code> folder, and {one ? "goes" : "go"} to the trash folder in S3. You can restore {one ? "it" : "them"} from the Trash tab.</>, confirmLabel: "Move to trash", tone: "danger" },
      restore: !one && { title: `Restore ${n} ${plural}?`, message: "They go back to the Combined_Photos folder (not to the website).", confirmLabel: "Restore", tone: "success" },
      delete: { title: `Delete ${n} ${plural} permanently?`, message: <>The {plural} {one ? "is" : "are"} deleted from S3 for good. <strong>This cannot be undone.</strong></>, confirmLabel: "Delete permanently", tone: "danger" },
    }[action];
    if (ask && !(await confirm(ask))) return;

    const spec = ACTIONS[action];
    const done = [];
    const failed = [];
    setFailures([]);
    setBusy({ action, done: 0, total: ids.length });
    try {
      for (let i = 0; i < ids.length; i += CHUNK) {
        const chunk = ids.slice(i, i + CHUNK);
        const { data: res } = await api.post(spec.url, { ids: chunk, ...spec.body }, { timeout: 120_000 });
        done.push(...(res.data.ok ?? []));
        failed.push(...(res.data.failed ?? []));
        setBusy({ action, done: Math.min(ids.length, i + chunk.length), total: ids.length });
      }
    } catch (err) {
      toast(apiError(err).message, "error");
    } finally {
      setBusy(null);
      if (done.length) toast(`${fmtNumber(done.length)} ${done.length === 1 ? "photo" : "photos"} ${spec.done}`);
      if (failed.length) {
        setFailures(failed);
        toast(`${fmtNumber(failed.length)} could not be ${spec.done} — see the list above the photos`, "error");
      }
      if (done.length) selection.onToggleAll(done, false);
      if (preview && done.includes(preview.id)) setPreview(null);
      reload();
    }
  }

  const where = meta?.bucket ? `s3://${meta.bucket}/${isTrash ? meta.trash_prefix : isWebsite ? meta.website_prefix : meta.prefix}` : null;
  const from = pageKnown ? trail.length * PAGE_SIZE + 1 : null;

  return (
    <>
      <PageHeader
        title="S3 Photo Library"
        crumbs={["Content"]}
        subtitle="Photos of the S3 Combined_Photos folder, read live from S3, 20 per page. Photos you show on the website appear on its Photos page, smallest first."
        actions={
          <div className="cluster">
            <button type="button" className="btn btn--ghost" onClick={reload} disabled={loading} title="Read this page from S3 again">
              <RefreshCw size={15} /> Refresh
            </button>
            <a href={`${SITE_URL}/photos`} target="_blank" rel="noopener noreferrer" className="btn btn--ghost">
              <ExternalLink size={15} /> View website page
            </a>
          </div>
        }
      />

      {meta && !meta.enabled ? (
        <div className="alert alert--warning">
          <AlertTriangle size={16} aria-hidden="true" /> The S3 photo library is not configured on the server. Set{" "}
          <code>S3_LIBRARY_PREFIX=Combined_Photos/</code>, <code>S3_LIBRARY_SECRET</code> and <code>AWS_S3_BUCKET_NAME</code> in <code>backend/.env</code>, then restart the API.
        </div>
      ) : (
        <section className="s3lib__info">
          <Cloud size={18} aria-hidden="true" />
          <div>
            {where && <>Listing <code>{where}</code> straight from S3 — nothing about the photos is stored in the database. </>}
            {isWebsite
              ? "These are the website's copies, smallest first, exactly as visitors see them."
              : isTrash
                ? "Photos moved to trash, by file name. Restore puts a photo back in the Combined_Photos folder."
                : "Photos are listed by file name: S3 cannot sort lakhs of files by size or count them quickly."}
          </div>
        </section>
      )}

      <div className="resource-tabs" role="tablist" aria-label="Photo lists">
        {TABS.map((tab) => (
          <button
            key={tab.key}
            type="button"
            role="tab"
            aria-selected={f.set === tab.key}
            className={`resource-tab ${f.set === tab.key ? "is-active" : ""}`}
            onClick={() => switchTab(tab.key)}
          >
            <tab.icon size={14} aria-hidden="true" /> {tab.label}
          </button>
        ))}
      </div>

      <div className="toolbar">
        {!isWebsite && (
          <label className="search">
            <Search size={16} aria-hidden="true" />
            <span className="sr-only">File name starts with</span>
            <input
              className="input"
              placeholder="File name starts with… e.g. 01-11-2026 or 01-11-2026_Name (exact capitals)"
              value={search}
              maxLength={200}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
        )}
        {canSelect && rows.length > 0 && (
          <label className="toggle">
            <input type="checkbox" checked={allPageSelected} onChange={togglePage} /> Select page
          </label>
        )}
        <span className="muted toolbar__count">
          {rows.length > 0 && from !== null && <>Photos <strong>{fmtNumber(from)}–{fmtNumber(from + rows.length - 1)}</strong></>}
        </span>
      </div>

      {failures.length > 0 && (
        <div className="alert alert--warning s3lib__failures" role="status">
          <div>
            <strong>{fmtNumber(failures.length)} photo(s) could not be changed:</strong>
            <ul>
              {failures.slice(0, 8).map((x) => <li key={x.id}><code>{x.name}</code> — {x.reason}</li>)}
              {failures.length > 8 && <li>… and {fmtNumber(failures.length - 8)} more</li>}
            </ul>
          </div>
          <button type="button" className="icon-btn" onClick={() => setFailures([])} aria-label="Dismiss"><X size={16} /></button>
        </div>
      )}

      {error && (
        <div className="alert alert--error">
          {error.message} <button type="button" className="btn btn--ghost btn--sm" onClick={reload}>Try again</button>
        </div>
      )}

      {loading && !rows.length && (
        <div className="photo-grid">
          {Array.from({ length: 10 }, (_, i) => <div key={i} className="skeleton photo-card--skeleton" />)}
        </div>
      )}

      {!loading && !error && meta?.enabled && !rows.length && (
        <EmptyState
          title={f.after ? "No more photos" : f.q ? "No file names start with that" : isTrash ? "Trash is empty" : isWebsite ? "No photos on the website yet" : "No photos in the folder"}
          icon={isTrash ? Trash2 : Images}
        >
          {f.after ? "This was the last page."
            : f.q ? "Check the spelling and the capital letters: file names must begin with exactly this text."
            : isWebsite ? "Select photos in “All photos” and click Show on website."
            : isTrash ? "Photos moved to trash appear here, ready to restore or delete permanently."
            : "Upload images to the Combined_Photos folder in S3."}
        </EmptyState>
      )}

      {rows.length > 0 && (
        <div className="photo-grid" aria-busy={loading}>
          {rows.map((r) => {
            const selected = selection.selected.has(r.id);
            const label = r.name ?? "Website photo";
            return (
              <article key={r.id} className={`photo-card ${r.on_website ? "is-featured" : ""} ${selected ? "is-selected" : ""}`}>
                {canSelect && (
                  <label className="photo-card__check">
                    <input type="checkbox" checked={selected} onChange={() => toggle(r.id)} aria-label={`Select ${label}`} />
                  </label>
                )}
                {!isTrash && <WebsiteBadge value={r.on_website} />}
                <button type="button" className="photo-card__img" onClick={() => setPreview(r)} aria-label={`Open ${label}`}>
                  <LibraryImage photo={r} onRetry={reload} />
                </button>
                <div className="photo-card__body">
                  <strong className="s3lib__name" title={r.name ?? r.id}>{r.name ?? <span className="muted">Original name unknown</span>}</strong>
                  <small>
                    <strong>{fmtBytes(r.size_bytes)}</strong>
                    {r.last_modified && (isTrash || isWebsite
                      ? ` · ${isTrash ? "trashed" : "shown"} ${timeAgo(r.last_modified)}`
                      : ` · ${fmtDateTime(r.last_modified).split(",")[0]}`)}
                  </small>
                </div>
                <div className="photo-card__actions">
                  <CardActions photo={r} set={f.set} canWrite={canWrite} canDelete={canDelete} busy={Boolean(busy)} run={run} />
                </div>
              </article>
            );
          })}
        </div>
      )}

      {(rows.length > 0 || f.after) && (
        <nav className="pagination" aria-label="Pages">
          <span className="pagination__info">
            {pageKnown ? <>Page <strong>{fmtNumber(trail.length + 1)}</strong> · 20 per page</> : "Opened part-way through the list · 20 per page"}
          </span>
          <div className="pagination__nav">
            {pageKnown ? (
              <button type="button" className="btn btn--outline btn--sm" disabled={loading || !f.after} onClick={goPrevious}><ChevronLeft size={14} /> Previous</button>
            ) : (
              <button type="button" className="btn btn--outline btn--sm" disabled={loading} onClick={goFirst}><ChevronsLeft size={14} /> First page</button>
            )}
            <button type="button" className="btn btn--outline btn--sm" disabled={loading || !meta?.next} onClick={goNext}>Next <ChevronRight size={14} /></button>
          </div>
        </nav>
      )}

      {canSelect && (selection.selected.size > 0 || busy) && (
        <div className="bulk-bar" role="region" aria-label="Actions for selected photos">
          {busy ? (
            <span className="s3lib__progress" role="status">
              <Spinner size={14} /> Working… {fmtNumber(busy.done)} of {fmtNumber(busy.total)}
            </span>
          ) : (
            <>
              <strong>{fmtNumber(selection.selected.size)} selected</strong>
              {isTrash ? (
                <>
                  <button type="button" className="btn btn--success btn--sm" onClick={() => run("restore", [...selection.selected])}><RotateCcw size={14} /> Restore</button>
                  <button type="button" className="btn btn--danger btn--sm" onClick={() => run("delete", [...selection.selected])}><Trash2 size={14} /> Delete permanently</button>
                </>
              ) : isWebsite ? (
                <button type="button" className="btn btn--ghost btn--sm" onClick={() => run("unpublish", [...selection.selected])}><EyeOff size={14} /> Remove from website</button>
              ) : (
                <>
                  {canWrite && <button type="button" className="btn btn--success btn--sm" onClick={() => run("show", [...selection.selected])}><Eye size={14} /> Show on website</button>}
                  {canWrite && <button type="button" className="btn btn--ghost btn--sm" onClick={() => run("hide", [...selection.selected])}><EyeOff size={14} /> Remove from website</button>}
                  {canDelete && <button type="button" className="btn btn--danger-ghost btn--sm" onClick={() => run("trash", [...selection.selected])}><Trash2 size={14} /> Move to trash</button>}
                </>
              )}
              <button type="button" className="icon-btn" onClick={selection.clear} aria-label="Clear selection"><X size={16} /></button>
            </>
          )}
        </div>
      )}

      <Drawer
        open={Boolean(preview)}
        onClose={() => setPreview(null)}
        title={preview ? preview.name ?? "Website photo" : ""}
        wide
        footer={preview && (
          <div className="cluster">
            <CardActions photo={preview} set={f.set} canWrite={canWrite} canDelete={canDelete} busy={Boolean(busy)} run={run} />
          </div>
        )}
      >
        {preview && (
          <div className="s3lib__preview">
            <div className="s3lib__preview-img"><LibraryImage photo={preview} onRetry={reload} large /></div>
            <dl className="s3lib__facts">
              <dt>File</dt><dd><code>{preview.name ?? "Original name unknown"}</code></dd>
              {isWebsite && <><dt>Website copy</dt><dd><code>{preview.id}</code></dd></>}
              <dt>Size</dt><dd>{fmtBytes(preview.size_bytes)} ({fmtNumber(preview.size_bytes)} bytes)</dd>
              <dt>{isTrash ? "Moved to trash" : isWebsite ? "Shown on the website" : "Uploaded to S3"}</dt><dd>{fmtDateTime(preview.last_modified)}</dd>
              <dt>Website</dt>
              <dd>{isTrash ? "In trash" : preview.on_website ? "Shown" : preview.on_website === false ? "Not shown" : "Could not check (S3 did not answer) — click Refresh"}</dd>
            </dl>
            {preview.url && (
              <a className="btn btn--ghost btn--sm" href={preview.url} target="_blank" rel="noopener noreferrer"><ExternalLink size={14} /> Open full size</a>
            )}
          </div>
        )}
      </Drawer>
    </>
  );
}

function WebsiteBadge({ value }) {
  if (value === true) return <span className="photo-card__badge photo-card__badge--live"><CheckCircle2 size={12} aria-hidden="true" /> On website</span>;
  if (value === false) return <span className="photo-card__badge photo-card__badge--off"><EyeOff size={12} aria-hidden="true" /> Hidden</span>;
  return <span className="photo-card__badge photo-card__badge--off" title="S3 did not answer the website check. Click Refresh."><HelpCircle size={12} aria-hidden="true" /> Unknown</span>;
}

function CardActions({ photo, set, canWrite, canDelete, busy, run }) {
  if (set === "trash") {
    if (!canDelete) return <span className="muted">In trash</span>;
    return (
      <>
        <button type="button" className="btn btn--success btn--sm" disabled={busy} onClick={() => run("restore", [photo.id])}><RotateCcw size={14} /> Restore</button>
        <button type="button" className="btn btn--danger-ghost btn--sm" disabled={busy} onClick={() => run("delete", [photo.id])} title="Delete permanently"><Trash2 size={14} /> Delete</button>
      </>
    );
  }
  if (set === "website") {
    if (!canWrite) return <span className="muted">View only</span>;
    return <button type="button" className="btn btn--ghost btn--sm" disabled={busy} onClick={() => run("unpublish", [photo.id])}><EyeOff size={14} /> Remove from website</button>;
  }
  return (
    <>
      {canWrite && (photo.on_website ? (
        <button type="button" className="btn btn--ghost btn--sm" disabled={busy} onClick={() => run("hide", [photo.id])}><EyeOff size={14} /> Remove</button>
      ) : (
        <button type="button" className="btn btn--success btn--sm" disabled={busy} onClick={() => run("show", [photo.id])}><Eye size={14} /> Show on website</button>
      ))}
      {canDelete && (
        <button type="button" className="icon-btn" disabled={busy} onClick={() => run("trash", [photo.id])} aria-label="Move to trash" title="Move to trash"><Trash2 size={15} /></button>
      )}
      {!canWrite && !canDelete && <span className="muted">View only</span>}
    </>
  );
}

// A signed S3 link: if it fails (expired after the page stayed open for an hour, S3 briefly unreachable) the card
// says so and offers a reload instead of showing a broken image
function LibraryImage({ photo, onRetry, large = false }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [photo.url]);
  if (!photo.url || failed) {
    return (
      <span className="s3lib__noimg">
        <ImageOff size={large ? 28 : 20} aria-hidden="true" />
        <span>Image unavailable</span>
        <span role="button" tabIndex={0} className="s3lib__reload" onClick={(e) => { e.stopPropagation(); onRetry(); }}
          onKeyDown={(e) => { if (e.key === "Enter") { e.stopPropagation(); onRetry(); } }}>
          Reload
        </span>
      </span>
    );
  }
  return <img src={photo.url} alt={photo.name ?? "Website photo"} loading={large ? "eager" : "lazy"} decoding="async" onError={() => setFailed(true)} />;
}
