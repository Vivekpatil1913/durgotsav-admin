import axios from "axios";

export const API_URL = (import.meta.env.VITE_API_URL || "").replace(/\/$/, "");
export const SITE_URL = (import.meta.env.VITE_SITE_URL || "http://localhost:5173").replace(/\/$/, "");
const TOKEN_KEY = "dgt26_admin_token";

export const tokenStore = {
  get: () => {
    try {
      return sessionStorage.getItem(TOKEN_KEY);
    } catch {
      return null;
    }
  },
  set: (t) => {
    try {
      // sessionStorage: the token dies with the tab, which suits shared office computers
      if (t) sessionStorage.setItem(TOKEN_KEY, t);
      else sessionStorage.removeItem(TOKEN_KEY);
    } catch {
      /* storage blocked */
    }
  },
};

export const api = axios.create({ baseURL: `${API_URL}/api`, timeout: 30000 });

api.interceptors.request.use((config) => {
  const token = tokenStore.get();
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

let onUnauthorized = () => {};
export const setUnauthorizedHandler = (fn) => {
  onUnauthorized = fn;
};
api.interceptors.response.use(
  (r) => r,
  (err) => {
    if (err.response?.status === 401 && !err.config?.url?.includes("/auth/login")) onUnauthorized();
    return Promise.reject(err);
  },
);

export function apiError(err) {
  const body = err?.response?.data?.error;
  if (body) return { status: err.response.status, message: body.message, details: body.details || {} };
  return { message: err?.message === "Network Error" ? "Cannot reach the API server" : err?.message || "Request failed", details: {} };
}

// The address of a stored image. Uploaded files are served by the API; other paths are in the website's /public folder.
// Rows written on a developer's machine may hold an absolute localhost address, and old imports a path without its
// leading slash or with Windows separators: all of them mean /uploads/….
export function assetUrl(p) {
  if (!p) return "";
  const path = String(p).trim().replace(/\\/g, "/").replace(/^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?(?=\/uploads\/)/i, "");
  if (/^(?:https?:|blob:|data:image\/)/i.test(path)) return path;
  const rooted = path.startsWith("/") ? path : `/${path}`;
  return rooted.startsWith("/uploads/") ? `${API_URL}${rooted}` : `${SITE_URL}${rooted}`;
}

// A participant photo's untouched original (short-lived link), for the rare photo whose copies cannot be loaded.
// Null when the original is not in S3.
export async function originalPhotoUrl(registrationId, photoId) {
  try {
    const { data } = await api.get(`/admin/registrations/${registrationId}/photos/${photoId}/original`);
    return data.data.url;
  } catch {
    return null;
  }
}

// Fetches a protected binary (PDF / CSV) with the auth header and hands it to the browser. No time limit: a full CSV
// export streams for as long as it has rows.
export async function downloadFile(url, params, filename, { open = false } = {}) {
  let res;
  try {
    res = await api.get(url, { params, responseType: "blob", timeout: 0 });
  } catch (err) {
    // An error answer arrives as a Blob too: read its JSON so apiError() shows the server's message
    if (err?.response?.data instanceof Blob) {
      try {
        err.response.data = JSON.parse(await err.response.data.text());
      } catch {
        /* not JSON — keep the generic message */
      }
    }
    throw err;
  }
  const href = URL.createObjectURL(res.data);
  if (open) window.open(href, "_blank", "noopener");
  else Object.assign(document.createElement("a"), { href, download: filename }).click();
  setTimeout(() => URL.revokeObjectURL(href), 60_000);
}
