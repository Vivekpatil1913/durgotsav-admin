import {
  AlertTriangle, CheckCircle2, ChevronLeft, ChevronRight, ChevronsLeft, Cloud, ExternalLink, EyeOff, Globe, HelpCircle,
  ImageOff, Images, RefreshCw, RotateCcw, Search, Trash2, X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Drawer, EmptyState, PageHeader, Pagination, Spinner, useSelection } from "../components/ui.jsx";
import { useAuth } from "../context/AuthContext.jsx";
import { useUi } from "../context/UiContext.jsx";
import { useDebounced, useFetch } from "../hooks/useFetch.js";
import { clean, useQueryState } from "../hooks/useQueryState.js";
import { api, apiError, SITE_URL } from "../lib/api.js";
import { fmtBytes, fmtDateTime, fmtNumber, timeAgo } from "../lib/format.js";

// S3 photo library: the images of the bucket's Combined_Photos/ folder, read live from S3 (nothing about them is
// stored in the database). Every photo is on the website's photo album unless an admin removes it; removing only
// takes it off the website (the photo stays in S3) and can be undone. Numbered pages of 10–100 with the total count
// and a page jump; a file-name search and the trash page with Next / Previous (S3 cannot count those).

const DEFAULTS = { set: "all", q: "", after: "", page: "1", limit: "20" };
const PAGE_SIZES = ["10", "20", "50", "100"];
const TABS = [
  { key: "all", label: "All photos", icon: Images },
  { key: "removed", label: "Removed from website", icon: EyeOff },
  { key: "trash", label: "Trash", icon: Trash2 },
];
// The server takes 200 names per request; a larger selection is sent in turns
const CHUNK = 200;
const MAX_SELECTED = 1000;

const ACTIONS = {
  remove: { url: "/admin/s3-library/website", body: { on_website: false }, done: "removed from the website" },
  show: { url: "/admin/s3-library/website", body: { on_website: true }, done: "restored to the website" },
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
  const isRemoved = f.set === "removed";
  const limit = PAGE_SIZES.includes(f.limit) ? f.limit : DEFAULTS.limit;
  const canSelect = isTrash ? canDelete : isRemoved ? canWrite : canWrite || canDelete;

  // Search and trash page with Next cursors: the positions of the pages before this one, so Previous can go back (S3
  // only lists forwards). Lost on a reload: the page then offers First page instead.
  const [trail, setTrail] = useState([]);
  const cursorPageKnown = !f.after || trail.length > 0;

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
  const { data, loading, error, reload } = useFetch("/admin/s3-library", clean({ ...f, q: f.set === "all" ? f.q : "", limit }));
  const rows = data?.data ?? [];
  const meta = data?.meta;
  const paged = meta?.mode === "pages";

  // While the photos are being counted, read the page again every few seconds for the count's progress
  const counting = Boolean(meta?.counting || meta?.recounting);
  useEffect(() => {
    if (!counting || loading) return undefined;
    const timer = setTimeout(reload, 5000);
    return () => clearTimeout(timer);
  }, [counting, loading, reload]);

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
  function goPage(p) {
    setF({ page: String(p) });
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

  async function recount() {
    try {
      await api.post("/admin/s3-library/recount");
      toast("Counting the photos again in the background. The totals update in a few minutes for lakhs of photos.");
      reload();
    } catch (err) {
      toast(apiError(err).message, "error");
    }
  }

  async function run(action, ids) {
    if (!ids.length || busy) return;
    const n = fmtNumber(ids.length);
    const one = ids.length === 1;
    const plural = one ? "photo" : "photos";
    const it = one ? "it" : "them";
    const ask = {
      remove: {
        title: one ? "Remove this photo from the website?" : `Remove ${n} photos from the website?`,
        message: <>Visitors no longer see {one ? "it" : "them"} on the website's photo album. The {plural} {one ? "stays" : "stay"} in S3 (<code>Combined_Photos</code>), untouched: you can restore {it} from the “Removed from website” tab.</>,
        confirmLabel: "Remove from website",
        tone: "primary",
      },
      show: !one && { title: `Restore ${n} photos to the website?`, message: "They appear on the website's photo album again.", confirmLabel: "Restore to website", tone: "success" },
      trash: { title: `Move ${n} ${plural} to trash?`, message: <>The {plural} {one ? "leaves" : "leave"} the website and the <code>Combined_Photos</code> folder, and {one ? "goes" : "go"} to the trash folder in S3. You can restore {it} from the Trash tab.</>, confirmLabel: "Move to trash", tone: "danger" },
      restore: !one && { title: `Restore ${n} ${plural}?`, message: "They go back to the Combined_Photos folder, and to the website unless they had been removed from it.", confirmLabel: "Restore", tone: "success" },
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

  const where = meta?.bucket ? `s3://${meta.bucket}/${isTrash ? meta.trash_prefix : meta.prefix}` : null;
  const from = paged ? (meta.page - 1) * Number(limit) + 1 : cursorPageKnown ? trail.length * Number(limit) + 1 : null;

  return (
    <>
      <PageHeader
        title="S3 Photo Library"
        crumbs={["Content"]}
        subtitle="Every photo in the S3 Combined_Photos folder is on the website's photo album, unless you remove it. Removing only hides a photo from the website: it stays in S3."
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
          <code>S3_LIBRARY_PREFIX=Combined_Photos/</code> and <code>AWS_S3_BUCKET_NAME</code> in <code>backend/.env</code>, then restart the API.
        </div>
      ) : (
        <>
          {meta && <CountSummary meta={meta} canWrite={canWrite} onRecount={recount} />}
          <section className="s3lib__info">
            <Cloud size={18} aria-hidden="true" />
            <div>
              {where && <>Listing <code>{where}</code> straight from S3 — nothing about the photos is stored in the database. </>}
              {isRemoved
                ? "Photos taken off the website. They are still in the Combined_Photos folder; Restore puts them back on the website."
                : isTrash
                  ? "Photos moved to trash, by file name. Restore puts a photo back in the Combined_Photos folder (and on the website, unless it had been removed from it)."
                  : "Photos are listed by file name, the order S3 keeps them in — the same order as on the website."}
            </div>
          </section>
        </>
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
            {tab.key === "removed" && meta?.removed_total > 0 && <span className="tab-badge">{fmtNumber(meta.removed_total)}</span>}
          </button>
        ))}
      </div>

      <div className="toolbar">
        {f.set === "all" && (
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
        <label className="s3lib__page-size">
          <span>Per page</span>
          <select
            className="input"
            value={limit}
            onChange={(e) => {
              setTrail([]);
              setF({ limit: e.target.value, after: "" });
            }}
            aria-label="Photos per page"
          >
            {PAGE_SIZES.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
        {canSelect && rows.length > 0 && (
          <label className="toggle">
            <input type="checkbox" checked={allPageSelected} onChange={togglePage} /> Select page
          </label>
        )}
        <span className="muted toolbar__count">
          {rows.length > 0 && from !== null && <>Photos <strong>{fmtNumber(from)}–{fmtNumber(from + rows.length - 1)}</strong></>}
          {paged && meta.total !== null && <> of <strong>{fmtNumber(meta.total)}</strong></>}
        </span>
      </div>

      {f.q && f.set === "all" && <p className="muted s3lib__hint">Search results page with Previous / Next: S3 cannot count the matches.</p>}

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
          title={f.after ? "No more photos" : f.q ? "No file names start with that" : isTrash ? "Trash is empty" : isRemoved ? "No photos removed from the website" : "No photos in the folder"}
          icon={isTrash ? Trash2 : isRemoved ? Globe : Images}
        >
          {f.after ? "This was the last page."
            : f.q ? "Check the spelling and the capital letters: file names must begin with exactly this text."
            : isRemoved ? "Every photo of the Combined_Photos folder is on the website."
            : isTrash ? "Photos moved to trash appear here, ready to restore or delete permanently."
            : "Upload images to the Combined_Photos folder in S3."}
        </EmptyState>
      )}

      {rows.length > 0 && (
        <div className="photo-grid" aria-busy={loading}>
          {rows.map((r) => {
            const selected = selection.selected.has(r.id);
            return (
              <article key={r.id} className={`photo-card ${r.on_website ? "is-featured" : ""} ${selected ? "is-selected" : ""}`}>
                {canSelect && (
                  <label className="photo-card__check">
                    <input type="checkbox" checked={selected} onChange={() => toggle(r.id)} aria-label={`Select ${r.name}`} />
                  </label>
                )}
                {!isTrash && <WebsiteBadge value={r.on_website} />}
                <button type="button" className="photo-card__img" onClick={() => setPreview(r)} aria-label={`Open ${r.name}`}>
                  <LibraryImage photo={r} onRetry={reload} />
                </button>
                <div className="photo-card__body">
                  <strong className="s3lib__name">{r.name}</strong>
                  <small>
                    {r.size_bytes !== null && <strong>{fmtBytes(r.size_bytes)}</strong>}
                    {r.last_modified && (isTrash ? ` · trashed ${timeAgo(r.last_modified)}` : ` · ${fmtDateTime(r.last_modified).split(",")[0]}`)}
                    {r.in_folder === false && <span className="text-danger"> No longer in the photo folder</span>}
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

      {paged && meta.total !== null && rows.length > 0 && (
        <Pagination meta={{ page: meta.page, totalPages: meta.totalPages, total: meta.total, limit: Number(limit) }} onPage={goPage} noun="images" numbered />
      )}
      {paged && meta.total === null && (rows.length > 0 || meta.page > 1) && (
        <nav className="pagination" aria-label="Pages">
          <span className="pagination__info">Page <strong>{fmtNumber(meta.page)}</strong> · the total appears once the photos are counted</span>
          <div className="pagination__nav">
            <button type="button" className="btn btn--outline btn--sm" disabled={loading || meta.page <= 1} onClick={() => goPage(meta.page - 1)}><ChevronLeft size={14} /> Previous</button>
            <button type="button" className="btn btn--outline btn--sm" disabled={loading || !meta.has_next} onClick={() => goPage(meta.page + 1)}>Next <ChevronRight size={14} /></button>
          </div>
        </nav>
      )}
      {meta?.mode === "cursor" && (rows.length > 0 || f.after) && (
        <nav className="pagination" aria-label="Pages">
          <span className="pagination__info">
            {cursorPageKnown ? <>Page <strong>{fmtNumber(trail.length + 1)}</strong> · {limit} per page</> : `Opened part-way through the list · ${limit} per page`}
          </span>
          <div className="pagination__nav">
            {cursorPageKnown ? (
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
              ) : isRemoved ? (
                <button type="button" className="btn btn--success btn--sm" onClick={() => run("show", [...selection.selected])}><RotateCcw size={14} /> Restore to website</button>
              ) : (
                <>
                  {canWrite && <button type="button" className="btn btn--ghost btn--sm" onClick={() => run("remove", [...selection.selected])}><EyeOff size={14} /> Remove from website</button>}
                  {canWrite && <button type="button" className="btn btn--ghost btn--sm" onClick={() => run("show", [...selection.selected])}><RotateCcw size={14} /> Restore to website</button>}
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
        title={preview?.name ?? ""}
        wide
        footer={preview && (
          <div className="cluster">
            <CardActions photo={preview} set={f.set} canWrite={canWrite} canDelete={canDelete} busy={Boolean(busy)} run={run} />
            {f.set === "all" && canDelete && (
              <button type="button" className="btn btn--danger-ghost btn--sm" disabled={Boolean(busy)} onClick={() => run("trash", [preview.id])}><Trash2 size={14} /> Move to trash</button>
            )}
          </div>
        )}
      >
        {preview && (
          <div className="s3lib__preview">
            <div className="s3lib__preview-img"><LibraryImage photo={preview} onRetry={reload} large /></div>
            <dl className="s3lib__facts">
              <dt>File</dt><dd><code>{preview.name}</code></dd>
              {preview.size_bytes !== null && <><dt>Size</dt><dd>{fmtBytes(preview.size_bytes)} ({fmtNumber(preview.size_bytes)} bytes)</dd></>}
              {preview.last_modified && <><dt>{isTrash ? "Moved to trash" : "Uploaded to S3"}</dt><dd>{fmtDateTime(preview.last_modified)}</dd></>}
              <dt>Website</dt>
              <dd>{isTrash ? "In trash" : preview.on_website ? "Shown on the website" : "Removed from the website"}</dd>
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

// Totals of the folder: all photos, on the website, removed; when they were counted, and a recount for admins
function CountSummary({ meta, canWrite, onRecount }) {
  if (meta.counting) {
    return (
      <section className="s3lib__counts" aria-live="polite">
        <Spinner size={14} />
        <span>Counting the photos in S3{meta.scanned !== null && <> — <strong>{fmtNumber(meta.scanned)}</strong> so far</>}. The total and page numbers appear when it finishes (a few minutes for lakhs of photos).</span>
      </section>
    );
  }
  return (
    <section className="s3lib__counts" aria-live="polite">
      <div className="s3lib__count"><span>Total images in S3</span><strong>{fmtNumber(meta.library_total)}</strong></div>
      <div className="s3lib__count s3lib__count--live"><span>On website</span><strong>{fmtNumber(meta.website_total)}</strong></div>
      <div className="s3lib__count"><span>Removed from website</span><strong>{fmtNumber(meta.removed_total)}</strong></div>
      <div className="s3lib__count-when">
        {meta.recounting
          ? <span><Spinner size={12} /> Counting again{meta.scanned !== null && <> — {fmtNumber(meta.scanned)} so far</>}…</span>
          : <span title={fmtDateTime(meta.counted_at)}>Counted {timeAgo(meta.counted_at)}</span>}
        {canWrite && !meta.recounting && (
          <button type="button" className="btn btn--ghost btn--sm" onClick={onRecount} title="Count the photos in S3 again (e.g. after uploading photos to S3)">
            <RefreshCw size={13} /> Count again
          </button>
        )}
      </div>
    </section>
  );
}

function WebsiteBadge({ value }) {
  if (value === true) return <span className="photo-card__badge photo-card__badge--live"><CheckCircle2 size={12} aria-hidden="true" /> On website</span>;
  if (value === false) return <span className="photo-card__badge photo-card__badge--off"><EyeOff size={12} aria-hidden="true" /> Removed</span>;
  return <span className="photo-card__badge photo-card__badge--off"><HelpCircle size={12} aria-hidden="true" /> Unknown</span>;
}

// One button per card: Remove (on the website) or Restore (removed). Trash stays in the preview and the selection bar.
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
  if (!canWrite) return <span className="muted">View only</span>;
  return photo.on_website ? (
    <button type="button" className="btn btn--ghost btn--sm" disabled={busy} onClick={() => run("remove", [photo.id])}><EyeOff size={14} /> Remove</button>
  ) : (
    <button type="button" className="btn btn--success btn--sm" disabled={busy} onClick={() => run("show", [photo.id])}>
      <RotateCcw size={14} /> {photo.in_folder === false ? "Clear from list" : "Restore to website"}
    </button>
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
        {photo.in_folder !== false && (
          <span role="button" tabIndex={0} className="s3lib__reload" onClick={(e) => { e.stopPropagation(); onRetry(); }}
            onKeyDown={(e) => { if (e.key === "Enter") { e.stopPropagation(); onRetry(); } }}>
            Reload
          </span>
        )}
      </span>
    );
  }
  return <img src={photo.url} alt={photo.name} loading={large ? "eager" : "lazy"} decoding="async" onError={() => setFailed(true)} />;
}
