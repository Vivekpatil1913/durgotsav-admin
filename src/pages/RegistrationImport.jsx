import { Download, FileSpreadsheet, RefreshCw, Upload } from "lucide-react";
import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { downloadImportTemplate, IMPORT_STATUS, ImportDrawer, ProgressBar } from "../components/ImportDrawer.jsx";
import { Badge, DataTable, PageHeader } from "../components/ui.jsx";
import { useAuth } from "../context/AuthContext.jsx";
import { useUi } from "../context/UiContext.jsx";
import { useFetch } from "../hooks/useFetch.js";
import { fmtDateTime, fmtNumber } from "../lib/format.js";

// Admin → Registrations → Bulk import: upload an Excel / CSV sheet (+ optional photo ZIP); every valid row is approved
// with its certificate. Lists recent imports with their progress and summary.
export default function RegistrationImport() {
  const { toast } = useUi();
  const { hasPermission, hasExplicitPermission } = useAuth();
  const canImport = hasPermission("registrations", "write") && hasExplicitPermission("moderation_bulk");
  const [params, setParams] = useSearchParams();
  const [drawer, setDrawer] = useState(params.get("new") === "1" && canImport ? { importId: null } : null);
  const { data, loading, error, reload } = useFetch("/admin/registrations/imports");
  const rows = data?.data ?? [];
  const anyRunning = rows.some((r) => ["queued", "processing"].includes(r.status));

  // ?new=1 (the "Import Excel" buttons elsewhere) opens the upload form once
  useEffect(() => {
    if (params.get("new")) setParams({}, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keep the list's progress moving while an import runs
  useEffect(() => {
    if (!anyRunning) return undefined;
    const t = setInterval(reload, 3000);
    return () => clearInterval(t);
  }, [anyRunning, reload]);

  const columns = [
    { key: "id", label: "#", render: (r) => <span className="mono">{r.id}</span> },
    { key: "file", label: "File", render: (r) => (
      <div className="cell-stack">
        <strong><FileSpreadsheet size={14} /> {r.file_name}</strong>
        {r.zip_name && <small>+ {r.zip_name}</small>}
      </div>
    ) },
    { key: "status", label: "Status", render: (r) => (
      <div className="cell-stack" style={{ minWidth: 150 }}>
        <Badge tone={IMPORT_STATUS[r.status].tone}>{IMPORT_STATUS[r.status].label}</Badge>
        {["queued", "processing"].includes(r.status) && <ProgressBar percent={r.percent} indeterminate={!r.total_rows} />}
      </div>
    ) },
    { key: "total", label: "Total rows", render: (r) => fmtNumber(r.total_rows) },
    { key: "imported", label: "Approved & saved", render: (r) => <span className="text-success">{fmtNumber(r.imported_rows)}</span> },
    { key: "failed", label: "Skipped / failed", render: (r) => (r.failed_rows ? <span className="text-danger">{fmtNumber(r.failed_rows)}</span> : "0") },
    { key: "by", label: "By", render: (r) => <small>{r.created_by_name ?? "—"}</small> },
    { key: "created_at", label: "Uploaded", render: (r) => <small>{fmtDateTime(r.created_at)}</small> },
  ];

  return (
    <>
      <PageHeader
        title="Bulk import"
        crumbs={["Participation", "Registrations"]}
        subtitle="Import registrations from Excel or CSV. Every valid row is approved automatically and gets its certificate."
        actions={(
          <>
            <button type="button" className="btn btn--ghost" onClick={() => downloadImportTemplate(toast)}><Download size={16} /> Download sample template</button>
            {canImport && <button type="button" className="btn btn--primary" onClick={() => setDrawer({ importId: null })}><Upload size={16} /> Import Excel</button>}
          </>
        )}
      />

      {!canImport && <div className="alert alert--warning">Importing needs the Registrations write and Bulk Review permissions. You can view earlier imports.</div>}

      <section className="panel panel--flush">
        <div className="panel__head">
          <h2>Recent imports</h2>
          <button type="button" className="btn btn--ghost btn--sm" onClick={reload}><RefreshCw size={14} /> Refresh</button>
        </div>
        <DataTable columns={columns} rows={rows} loading={loading} error={error} onRowClick={(r) => setDrawer({ importId: r.id })}
          empty="No imports yet. Download the sample template, fill it in and click Import Excel." />
      </section>

      <ImportDrawer open={Boolean(drawer)} importId={drawer?.importId ?? null} onClose={() => { setDrawer(null); reload(); }} onChanged={reload} />
    </>
  );
}
