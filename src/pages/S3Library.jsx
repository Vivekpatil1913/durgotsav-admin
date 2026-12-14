import {
  AlertTriangle, ArrowDown, ArrowUp, CheckCircle2, ChevronLeft, ChevronRight, ChevronsLeft, Cloud, ExternalLink, EyeOff, Globe,
  HelpCircle, ImageOff, Images, ListOrdered, Pin, PinOff, RefreshCw, RotateCcw, Search, Trash2, X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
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
// Website order: admins choose photos the website shows first (page 1 on, in their order) or last (its last pages);
// every other photo keeps its file-name place between the two. Kept in one small file in S3 (website-order.json).

const DEFAULTS = { set: "all", q: "", after: "", page: "1", limit: "20", list: "first" };
const PAGE_SIZES = ["10", "20", "50", "100"];
const TABS = [
  { key: "all", label: "All photos", icon: Images },
  { key: "order", label: "Website order", icon: ListOrdered },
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
  unpin: { url: "/admin/s3-library/order/unpin", done: "put back in file-name order" },
};
const LIST_NAME = { first: "Shown first", last: "Shown last" };

export default function S3Library() {
  const { toast, confirm } = useUi();
  const { hasPermission } = useAuth();
  const canWrite = hasPermission("s3_library", "write");
  const canDelete = hasPermission("s3_library", "delete");

  const [f, setF] = useQueryState(DEFAULTS);
  const isTrash = f.set === "trash";
  const isRemoved = f.set === "removed";
  const isOrder = f.set === "order";
  const list = f.list === "last" ? "last" : "first";
  const limit = PAGE_SIZES.includes(f.limit) ? f.limit : DEFAULTS.limit;
  const canSelect = isTrash ? canDelete : isRemoved || isOrder ? canWrite : canWrite || canDelete;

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

  const selection = useSelection({ set: f.set, q: f.q, list: isOrder ? list : "" });
  const { data, loading, error, reload } = useFetch("/admin/s3-library", clean({ ...f, q: f.set === "all" ? f.q : "", list: isOrder ? list : "", limit }));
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
  const [placing, setPlacing] = useState(null); // { ids, list } while the "website order" dialog is open

  // The open preview follows its row when the page is read again (its website order after a change)
  useEffect(() => {
    if (!preview) return;
    const fresh = rows.find((r) => r.id === preview.id);
    if (fresh && fresh !== preview) setPreview(fresh);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows]);

  const pageIds = rows.map((r) => r.id);
  const allPageSelected = pageIds.length > 0 && pageIds.every((id) => selection.selected.has(id));

  function switchTab(set) {
    setTrail([]);
    setFailures([]);
    setF({ set, after: "" });
  }
  function switchList(next) {
    setFailures([]);
    setF({ list: next });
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
      unpin: !one && { title: `Put ${n} photos back in file-name order?`, message: "They leave the website order and appear at their usual place among the other photos, by file name. Nothing else changes.", confirmLabel: "Back to file-name order", tone: "primary" },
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

  // Puts photos into the website order (in the order they were selected), in turns of CHUNK. With a position, each
  // turn goes right after the photos the turns before it placed.
  async function placeInOrder({ ids, list: target, position }) {
    setPlacing(null);
    if (!ids.length || busy) return;
    const done = [];
    const failed = [];
    setFailures([]);
    setBusy({ action: "pin", done: 0, total: ids.length });
    try {
      for (let i = 0; i < ids.length; i += CHUNK) {
        const chunk = ids.slice(i, i + CHUNK);
        const body = { ids: chunk, list: target, ...(position ? { position: position + done.length } : {}) };
        const { data: res } = await api.post("/admin/s3-library/order/pin", body, { timeout: 120_000 });
        done.push(...(res.data.ok ?? []));
        failed.push(...(res.data.failed ?? []));
        setBusy({ action: "pin", done: Math.min(ids.length, i + chunk.length), total: ids.length });
      }
    } catch (err) {
      toast(apiError(err).message, "error");
    } finally {
      setBusy(null);
      if (done.length) toast(`${fmtNumber(done.length)} ${done.length === 1 ? "photo" : "photos"} placed in “${LIST_NAME[target]}”`);
      if (failed.length) {
        setFailures(failed);
        toast(`${fmtNumber(failed.length)} could not be placed — see the list above the photos`, "error");
      }
      if (done.length) selection.onToggleAll(done, false);
      reload();
    }
  }

  // Moves one photo of the list shown to another place of it
  async function moveInOrder(photo, position) {
    if (busy) return;
    setFailures([]);
    setBusy({ action: "move", done: 0, total: 1 });
    try {
      await api.post("/admin/s3-library/order/move", { id: photo.id, list, position });
      toast(`Moved to place #${fmtNumber(position)} of “${LIST_NAME[list]}”`);
    } catch (err) {
      toast(apiError(err).message, "error");
    } finally {
      setBusy(null);
      reload();
    }
  }

  const where = meta?.bucket ? `s3://${meta.bucket}/${isTrash ? meta.trash_prefix : meta.prefix}` : null;
  const order = meta?.order;
  const orderCount = order ? order.first + order.last : 0;
  const pageSize = meta?.website_page_size ?? 10;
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
              {isOrder
                ? "The website shows the “Shown first” photos first, in this order, from page 1 on; then every other photo in file-name order; then the “Shown last” photos on its last pages. The photos themselves are not changed or copied."
                : isRemoved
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
            {tab.key === "order" && orderCount > 0 && <span className="tab-badge">{fmtNumber(orderCount)}</span>}
          </button>
        ))}
      </div>

      {isOrder && (
        <div className="s3lib__order-head">
          <div className="segmented" role="group" aria-label="Website order list">
            {["first", "last"].map((key) => (
              <button key={key} type="button" aria-pressed={list === key} onClick={() => switchList(key)}>
                {LIST_NAME[key]}{order && <> ({fmtNumber(order[key])})</>}
              </button>
            ))}
          </div>
          <p className="muted">
            {list === "first"
              ? <>Page 1 of the website shows places #1–#{pageSize}, page 2 places #{pageSize + 1}–#{pageSize * 2}, and so on. Use the arrows or a place number to change the order.</>
              : <>These photos come after every other photo: the last one here is the website's very last photo.</>}
            {order && <> At most {fmtNumber(order.max)} photos per list.</>}
          </p>
          {order?.unreadable && (
            <div className="alert alert--warning">
              <AlertTriangle size={16} aria-hidden="true" /> The saved website order could not be read, so the website shows file-name order. Placing a photo saves a new order.
            </div>
          )}
        </div>
      )}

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
          title={f.after ? "No more photos" : f.q ? "No file names start with that" : isOrder ? `No photos in “${LIST_NAME[list]}” yet` : isTrash ? "Trash is empty" : isRemoved ? "No photos removed from the website" : "No photos in the folder"}
          icon={isTrash ? Trash2 : isRemoved ? Globe : isOrder ? ListOrdered : Images}
        >
          {f.after ? "This was the last page."
            : isOrder ? <>In <strong>All photos</strong>, select photos (or open one) and choose <strong>{list === "first" ? "Show first" : "Show last"}</strong>. Until then the website shows all photos in file-name order.</>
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
                {isOrder ? <OrderBadge photo={r} /> : !isTrash && <WebsiteBadge value={r.on_website} />}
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
                  {!isOrder && r.website_order && <OrderChip photo={r} />}
                </div>
                <div className="photo-card__actions">
                  {isOrder ? (
                    <OrderCardActions photo={r} total={meta.total} canWrite={canWrite} busy={Boolean(busy)} onMove={moveInOrder} onUnpin={() => run("unpin", [r.id])} />
                  ) : (
                    <CardActions photo={r} set={f.set} canWrite={canWrite} canDelete={canDelete} busy={Boolean(busy)} run={run} />
                  )}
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
              ) : isOrder ? (
                <>
                  <button type="button" className="btn btn--ghost btn--sm" onClick={() => setPlacing({ ids: [...selection.selected], list: list === "first" ? "last" : "first" })}><Pin size={14} /> Move to “{LIST_NAME[list === "first" ? "last" : "first"]}”…</button>
                  <button type="button" className="btn btn--ghost btn--sm" onClick={() => run("unpin", [...selection.selected])}><PinOff size={14} /> Back to file-name order</button>
                </>
              ) : (
                <>
                  {canWrite && <button type="button" className="btn btn--primary btn--sm" onClick={() => setPlacing({ ids: [...selection.selected], list: "first" })}><Pin size={14} /> Show first…</button>}
                  {canWrite && <button type="button" className="btn btn--ghost btn--sm" onClick={() => setPlacing({ ids: [...selection.selected], list: "last" })}><Pin size={14} /> Show last…</button>}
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
            {!isOrder && <CardActions photo={preview} set={f.set} canWrite={canWrite} canDelete={canDelete} busy={Boolean(busy)} run={run} />}
            {(f.set === "all" || isOrder) && canWrite && preview.on_website && preview.in_folder !== false && (
              <>
                <button type="button" className="btn btn--ghost btn--sm" disabled={Boolean(busy)} onClick={() => setPlacing({ ids: [preview.id], list: "first" })}><Pin size={14} /> Show first…</button>
                <button type="button" className="btn btn--ghost btn--sm" disabled={Boolean(busy)} onClick={() => setPlacing({ ids: [preview.id], list: "last" })}><Pin size={14} /> Show last…</button>
              </>
            )}
            {(f.set === "all" || isOrder) && canWrite && preview.website_order && (
              <button type="button" className="btn btn--ghost btn--sm" disabled={Boolean(busy)} onClick={() => run("unpin", [preview.id])}><PinOff size={14} /> Back to file-name order</button>
            )}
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
              {!isTrash && <><dt>Website order</dt><dd>{orderText(preview)}</dd></>}
            </dl>
            {preview.url && (
              <a className="btn btn--ghost btn--sm" href={preview.url} target="_blank" rel="noopener noreferrer"><ExternalLink size={14} /> Open full size</a>
            )}
          </div>
        )}
      </Drawer>

      {placing && (
        <PlaceDialog request={placing} order={order} pageSize={pageSize} onCancel={() => setPlacing(null)} onConfirm={placeInOrder} />
      )}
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

// ---------------------------------------------------------------- website order

function orderText(photo) {
  const o = photo.website_order;
  if (!o) return "File-name order (not chosen)";
  return `${LIST_NAME[o.list]} · place #${fmtNumber(o.position)} · ${orderWhere(photo)}`;
}

function orderWhere(photo) {
  const o = photo.website_order;
  if (photo.on_website === false) return "not shown: removed from the website";
  if (photo.in_folder === false) return "not shown: no longer in the photo folder";
  if (o.page === null) return "page known once the photos are counted";
  return `website page ${fmtNumber(o.page)}`;
}

// On the cards of the other tabs: where the website order puts this photo
function OrderChip({ photo }) {
  const o = photo.website_order;
  const shown = photo.on_website !== false && photo.in_folder !== false;
  return (
    <span className={`s3lib__order-chip ${shown ? "" : "is-off"}`} title={orderText(photo)}>
      <Pin size={11} aria-hidden="true" /> {o.list === "first" ? "First" : "Last"} #{fmtNumber(o.position)}
      {shown && o.page !== null && <> · page {fmtNumber(o.page)}</>}
      {!shown && <> · not shown</>}
    </span>
  );
}

// On the cards of the Website order tab: the place, and the website page it is on
function OrderBadge({ photo }) {
  const o = photo.website_order;
  if (!o) return null;
  const shown = photo.on_website !== false && photo.in_folder !== false;
  return (
    <span className={`photo-card__badge ${shown ? "photo-card__badge--live" : "photo-card__badge--off"}`} title={orderText(photo)}>
      #{fmtNumber(o.position)}
      {shown ? (o.page !== null ? <> · Page {fmtNumber(o.page)}</> : null) : photo.on_website === false ? <> · Removed</> : <> · Not in folder</>}
    </span>
  );
}

function OrderCardActions({ photo, total, canWrite, busy, onMove, onUnpin }) {
  const [value, setValue] = useState("");
  const pos = photo.website_order?.position;
  if (!canWrite || !pos) return <span className="muted">View only</span>;
  const target = Number(value);
  const valid = value !== "" && Number.isInteger(target) && target >= 1 && target <= total && target !== pos;
  return (
    <div className="s3lib__order-actions">
      <div className="s3lib__order-row">
        <button type="button" className="btn btn--ghost btn--sm" disabled={busy || pos <= 1} onClick={() => onMove(photo, pos - 1)} title="One place earlier" aria-label={`Move ${photo.name} one place earlier`}>
          <ArrowUp size={14} />
        </button>
        <button type="button" className="btn btn--ghost btn--sm" disabled={busy || pos >= total} onClick={() => onMove(photo, pos + 1)} title="One place later" aria-label={`Move ${photo.name} one place later`}>
          <ArrowDown size={14} />
        </button>
        <form
          className="s3lib__order-go"
          onSubmit={(e) => {
            e.preventDefault();
            if (!valid || busy) return;
            onMove(photo, target);
            setValue("");
          }}
        >
          <input
            className="input"
            type="number"
            inputMode="numeric"
            min={1}
            max={total}
            placeholder="Place"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            aria-label={`New place for ${photo.name}, 1 to ${total}`}
          />
          <button type="submit" className="btn btn--outline btn--sm" disabled={busy || !valid}>Move</button>
        </form>
      </div>
      <button type="button" className="btn btn--ghost btn--sm" disabled={busy} onClick={onUnpin}><PinOff size={14} /> Back to file-name order</button>
    </div>
  );
}

// Where to put photos in the website order: which list, and where in it
function PlaceDialog({ request, order, pageSize, onCancel, onConfirm }) {
  const [list, setList] = useState(request.list);
  const [where, setWhere] = useState(request.list === "first" ? "start" : "end");
  const [value, setValue] = useState("");
  const saveBtn = useRef(null);
  const count = request.ids.length;
  const size = order?.[list] ?? 0;
  const max = order?.max ?? 1000;
  const room = Math.max(0, max - size);
  const position = where === "start" ? 1 : where === "at" ? Number(value) : null;
  const positionOk = where !== "at" || (value !== "" && Number.isInteger(position) && position >= 1 && position <= size + 1);

  useEffect(() => {
    saveBtn.current?.focus();
    // Modal like the confirm dialog: keys stop here, so Escape does not also close the preview drawer behind it
    const onKey = (e) => {
      e.stopPropagation();
      if (e.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function pickList(next) {
    setList(next);
    setWhere(next === "first" ? "start" : "end");
    setValue("");
  }

  // The places the photos get (photos already in the list may move, so this is the usual case)
  const from = list === "first" ? (where === "end" ? size + 1 : position) : null;
  const to = from ? from + count - 1 : null;
  const pages = from && positionOk ? [Math.ceil(from / pageSize), Math.ceil(to / pageSize)] : null;
  const n = fmtNumber(count);

  return (
    <div className="overlay s3lib__place-overlay" onClick={(e) => e.target === e.currentTarget && onCancel()}>
      <form
        className="dialog s3lib__place"
        role="dialog"
        aria-modal="true"
        aria-labelledby="place-title"
        onSubmit={(e) => {
          e.preventDefault();
          if (positionOk) onConfirm({ ids: request.ids, list, position: position ?? undefined });
        }}
      >
        <div className="dialog__icon dialog__icon--primary"><ListOrdered aria-hidden="true" /></div>
        <h2 id="place-title">{count === 1 ? "Where should this photo appear on the website?" : `Where should these ${n} photos appear on the website?`}</h2>

        <div className="segmented s3lib__place-lists" role="group" aria-label="List">
          {["first", "last"].map((key) => (
            <button key={key} type="button" aria-pressed={list === key} onClick={() => pickList(key)}>
              {LIST_NAME[key]} ({fmtNumber(order?.[key] ?? 0)})
            </button>
          ))}
        </div>

        <fieldset className="s3lib__place-where">
          <legend className="sr-only">Place in the list</legend>
          {list === "first" ? (
            <>
              <label><input type="radio" name="where" checked={where === "start"} onChange={() => setWhere("start")} /> At the very start: page 1, first photo</label>
              {size > 0 && <label><input type="radio" name="where" checked={where === "end"} onChange={() => setWhere("end")} /> After the {fmtNumber(size)} photo{size === 1 ? "" : "s"} already in “Shown first”</label>}
            </>
          ) : (
            <>
              <label><input type="radio" name="where" checked={where === "end"} onChange={() => setWhere("end")} /> At the very end: the website's last photo{count === 1 ? "" : "s"}</label>
              {size > 0 && <label><input type="radio" name="where" checked={where === "start"} onChange={() => setWhere("start")} /> Before the {fmtNumber(size)} photo{size === 1 ? "" : "s"} already in “Shown last”</label>}
            </>
          )}
          {size > 0 && (
            <label className="s3lib__place-at">
              <input type="radio" name="where" checked={where === "at"} onChange={() => setWhere("at")} /> At place
              <input
                className="input"
                type="number"
                inputMode="numeric"
                min={1}
                max={size + 1}
                value={value}
                onFocus={() => setWhere("at")}
                onChange={(e) => setValue(e.target.value)}
                aria-label={`Place, 1 to ${size + 1}`}
              />
              <span className="muted">of 1–{fmtNumber(size + 1)}</span>
            </label>
          )}
        </fieldset>

        <p className="s3lib__place-note">
          {list === "first"
            ? pages
              ? <>{count === 1 ? `It becomes photo #${fmtNumber(from)}` : `They become photos #${fmtNumber(from)}–#${fmtNumber(to)}`} of the website: page {fmtNumber(pages[0])}{pages[1] !== pages[0] && <>–{fmtNumber(pages[1])}</>}.</>
              : "Enter a place number."
            : positionOk ? "They appear on the website's last pages, after every other photo." : "Enter a place number."}
          {count > 1 && " The photos keep the order you selected them in."}
          {" "}Photos removed from the website cannot be placed.
        </p>
        {count > room && (
          <p className="s3lib__place-warn">
            <AlertTriangle size={14} aria-hidden="true" /> “{LIST_NAME[list]}” holds at most {fmtNumber(max)} photos: {room === 0 ? "it is full" : `only ${fmtNumber(room)} more fit`}. Photos already in it can still be moved.
          </p>
        )}

        <div className="dialog__actions">
          <button type="button" className="btn btn--ghost" onClick={onCancel}>Cancel</button>
          <button ref={saveBtn} type="submit" className="btn btn--primary" disabled={!positionOk}>Save order</button>
        </div>
      </form>
    </div>
  );
}
