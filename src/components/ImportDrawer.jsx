import { CheckCircle2, Download, FileSpreadsheet, FileArchive, ListChecks, Upload, XCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useUi } from "../context/UiContext.jsx";
import { api, apiError, downloadFile } from "../lib/api.js";
import { fmtDateTime, fmtNumber } from "../lib/format.js";
import { Badge, Drawer, Field, Spinner, StatCard } from "./ui.jsx";

export const IMPORT_STATUS = {
  queued: { label: "Queued", tone: "info" },
  processing: { label: "Processing", tone: "warning" },
  completed: { label: "Completed", tone: "success" },
  failed: { label: "Stopped", tone: "danger" },
};
const RUNNING = ["queued", "processing"];
const POLL_MS = 1500;
const TEMPLATE_NAME = "registration-import-template.xlsx";

export function downloadImportTemplate(toast) {
  return downloadFile("/admin/registrations/imports/template.xlsx", undefined, TEMPLATE_NAME)
    .catch((err) => toast(apiError(err).message, "error"));
}

export function ProgressBar({ percent, label, indeterminate }) {
  return (
    <div className="import-progress">
      <div className={`import-progress__track ${indeterminate ? "is-indeterminate" : ""}`} role="progressbar"
        aria-valuemin={0} aria-valuemax={100} aria-valuenow={indeterminate ? undefined : percent} aria-label={label}>
        <span style={indeterminate ? undefined : { width: `${Math.max(0, Math.min(100, percent))}%` }} />
      </div>
      {label && <small>{label}</small>}
    </div>
  );
}

/**
 * Upload an Excel / CSV sheet (and optionally a ZIP of photos), then follow the import live and show its summary.
 * importId: open an existing import's report instead of the upload form.
 */
export function ImportDrawer({ open, importId, onClose, onChanged }) {
  const { toast } = useUi();
  const [currentId, setCurrentId] = useState(importId ?? null);
  const [sheet, setSheet] = useState(null);
  const [zip, setZip] = useState(null);
  const [sendSms, setSendSms] = useState(true);
  const [uploading, setUploading] = useState(null); // upload percent while sending
  const [errors, setErrors] = useState({});
  const [job, setJob] = useState(null);
  const sheetInput = useRef(null);
  const zipInput = useRef(null);

  useEffect(() => {
    if (!open) return;
    setCurrentId(importId ?? null);
    setJob(null);
    setSheet(null);
    setZip(null);
    setErrors({});
    setUploading(null);
  }, [open, importId]);

  // Poll the import while it runs
  useEffect(() => {
    if (!open || !currentId) return undefined;
    let stop = false;
    let timer;
    const load = async () => {
      try {
        const { data } = await api.get(`/admin/registrations/imports/${currentId}`);
        if (stop) return;
        setJob(data.data);
        if (RUNNING.includes(data.data.status)) timer = setTimeout(load, POLL_MS);
        else onChanged?.();
      } catch (err) {
        if (!stop) {
          toast(apiError(err).message, "error");
          timer = setTimeout(load, POLL_MS * 4);
        }
      }
    };
    load();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, currentId]);

  async function submit(e) {
    e.preventDefault();
    if (!sheet) {
      setErrors({ file: "Choose the Excel (.xlsx) or CSV file" });
      return;
    }
    const form = new FormData();
    form.append("send_sms", String(sendSms));
    form.append("file", sheet);
    if (zip) form.append("photos", zip);
    setErrors({});
    setUploading(0);
    try {
      const { data } = await api.post("/admin/registrations/imports", form, {
        timeout: 0,
        onUploadProgress: (p) => p.total && setUploading(Math.round((p.loaded / p.total) * 100)),
      });
      setJob(data.data);
      setCurrentId(data.data.id);
      onChanged?.();
      toast("File uploaded — the import is running");
    } catch (err) {
      const e2 = apiError(err);
      setErrors({ form: e2.message, ...e2.details });
    } finally {
      setUploading(null);
    }
  }

  const running = job && RUNNING.includes(job.status);
  const title = currentId ? `Import #${currentId}` : "Import registrations from Excel";

  return (
    <Drawer open={open} onClose={onClose} title={title} wide
      footer={currentId ? (
        <>
          <button type="button" className="btn btn--ghost" onClick={onClose}>{running ? "Close (keeps running)" : "Close"}</button>
          {!running && <button key="again" type="button" className="btn btn--primary" onClick={() => { setCurrentId(null); setJob(null); }}><Upload size={16} /> Import another file</button>}
        </>
      ) : (
        <>
          <button type="button" className="btn btn--ghost" onClick={onClose} disabled={uploading !== null}>Cancel</button>
          <button key="submit" type="submit" form="import-form" className="btn btn--primary" disabled={uploading !== null}>
            {uploading !== null ? <><Spinner /> Uploading {uploading}%</> : <><Upload size={16} /> Upload &amp; import</>}
          </button>
        </>
      )}>
      {currentId ? <ImportReport job={job} /> : (
        <form id="import-form" className="stack" onSubmit={submit}>
          <div className="alert alert--info">
            Every valid row is <strong>approved automatically</strong> and gets its certificate. Columns:
            <strong> Full Name</strong>, <strong>Mobile Number</strong>, <strong>District</strong> (mandatory) and
            <strong> Photo URL</strong> or <strong>Photo File Name</strong> (with a ZIP of photos). Do not paste images into the sheet.
            <div style={{ marginTop: 8 }}>
              <button type="button" className="btn btn--ghost btn--sm" onClick={() => downloadImportTemplate(toast)}>
                <Download size={14} /> Download sample template
              </button>
            </div>
          </div>
          {errors.form && <div className="alert alert--error" role="alert">{errors.form}</div>}

          <Field label="Excel or CSV file" required error={errors.file} hint="An .xlsx or .csv file — any number of rows; they are processed in batches.">
            {(p) => <div className="import-file">
              <input id={p.id} ref={sheetInput} type="file" accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"
                onChange={(e) => setSheet(e.target.files?.[0] ?? null)} />
              <button type="button" className="btn btn--ghost" onClick={() => sheetInput.current?.click()}><FileSpreadsheet size={16} /> Choose file</button>
              <span className={sheet ? "" : "muted"}>{sheet ? `${sheet.name} (${(sheet.size / 1024 / 1024).toFixed(2)} MB)` : "No file chosen"}</span>
            </div>}
          </Field>

          <Field label="Photos ZIP (optional)" error={errors.photos} hint="Only when the sheet uses Photo File Name: one .zip holding those photos (JPG / PNG / WebP, each under 5 MB).">
            {(p) => <div className="import-file">
              <input id={p.id} ref={zipInput} type="file" accept=".zip,application/zip" onChange={(e) => setZip(e.target.files?.[0] ?? null)} />
              <button type="button" className="btn btn--ghost" onClick={() => zipInput.current?.click()}><FileArchive size={16} /> Choose ZIP</button>
              <span className={zip ? "" : "muted"}>{zip ? `${zip.name} (${(zip.size / 1024 / 1024).toFixed(1)} MB)` : "No ZIP chosen"}</span>
              {zip && <button type="button" className="btn btn--ghost btn--sm" onClick={() => { setZip(null); zipInput.current.value = ""; }}>Remove</button>}
            </div>}
          </Field>

          <label className="toggle">
            <input type="checkbox" checked={sendSms} onChange={(e) => setSendSms(e.target.checked)} />
            <span>Send each participant the certificate link by SMS (as on approval)</span>
          </label>

          {uploading !== null && <ProgressBar percent={uploading} label={`Uploading… ${uploading}%`} />}
        </form>
      )}
    </Drawer>
  );
}

function ImportReport({ job }) {
  const { toast } = useUi();
  const [busy, setBusy] = useState("");
  if (!job) return <div className="page-loading"><Spinner size={22} /></div>;
  const status = IMPORT_STATUS[job.status];
  const running = RUNNING.includes(job.status);
  const reading = running && !job.total_rows;

  async function download(kind) {
    setBusy(kind);
    try {
      await downloadFile(`/admin/registrations/imports/${job.id}/${kind}.csv`, undefined, `registration-import-${job.id}-${kind === "errors" ? "failed-rows" : "approved"}.csv`);
    } catch (err) {
      toast(apiError(err).message, "error");
    } finally {
      setBusy("");
    }
  }

  return (
    <div className="stack">
      <div className="cluster" style={{ justifyContent: "space-between" }}>
        <div className="cell-stack">
          <strong><FileSpreadsheet size={15} /> {job.file_name}{job.zip_name ? ` + ${job.zip_name}` : ""}</strong>
          <small className="muted">Started {fmtDateTime(job.started_at ?? job.created_at)}{job.created_by_name ? ` by ${job.created_by_name}` : ""}{job.finished_at ? ` · finished ${fmtDateTime(job.finished_at)}` : ""}</small>
        </div>
        <Badge tone={status.tone}>{status.label}</Badge>
      </div>

      {running && (
        <ProgressBar indeterminate={reading} percent={job.percent}
          label={reading ? (job.status === "queued" ? "Waiting for another import to finish…" : "Reading the file…")
            : `${fmtNumber(job.processed_rows)} of ${fmtNumber(job.total_rows)} rows processed (${job.percent}%)`} />
      )}
      {job.status === "completed" && <div className="alert alert--info"><CheckCircle2 size={16} /> Import finished. Approved registrations already have their certificates; emails and SMS go out in the background.</div>}
      {job.error && <div className="alert alert--error" role="alert"><XCircle size={16} /> {job.error}</div>}

      <div className="stat-grid">
        <StatCard label="Total rows" value={job.total_rows} icon={ListChecks} />
        <StatCard label="Approved & saved" value={job.imported_rows} icon={CheckCircle2} tone="success" hint="Certificate issued" />
        <StatCard label="Skipped / failed" value={job.failed_rows} icon={XCircle} tone={job.failed_rows ? "danger" : "brand"} hint="See reasons below" />
      </div>

      <div className="cluster">
        <button type="button" className="btn btn--ghost btn--sm" disabled={!job.imported_rows || busy} onClick={() => download("results")}>
          <Download size={14} /> {busy === "results" ? "Preparing…" : "Approved rows + certificate links (CSV)"}
        </button>
        <button type="button" className="btn btn--ghost btn--sm" disabled={!job.failed_rows || busy} onClick={() => download("errors")}>
          <Download size={14} /> {busy === "errors" ? "Preparing…" : "Failed rows with reasons (CSV)"}
        </button>
      </div>

      {job.errors?.length > 0 && (
        <section className="panel panel--flush">
          <div className="panel__head"><h2>Skipped / failed rows</h2>
            {job.failed_rows > job.errors_shown && <small className="muted">First {fmtNumber(job.errors_shown)} of {fmtNumber(job.failed_rows)} — download the CSV for all</small>}
          </div>
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Row</th><th>Full Name</th><th>Mobile</th><th>District</th><th>Reason</th></tr></thead>
              <tbody>
                {job.errors.map((e, i) => (
                  <tr key={`${e.row_no}-${i}`}>
                    <td className="mono">{e.row_no}</td>
                    <td className="mr">{e.name || <span className="muted">—</span>}</td>
                    <td className="mono">{e.phone || <span className="muted">—</span>}</td>
                    <td className="mr">{e.district || <span className="muted">—</span>}</td>
                    <td className="text-danger">{e.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
