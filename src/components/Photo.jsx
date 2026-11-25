import { ImageOff } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { assetUrl } from "../lib/api.js";

// Nothing at all after this long counts as a failure, so a stalled photo is tried again instead of staying blank
const LOAD_TIMEOUT_MS = 20_000;
const ORIGINAL_TIMEOUT_MS = 90_000; // many megabytes
const RETRY_DELAY_MS = 1_500;

// The same address once more, past anything the browser remembers about the failed attempt. A presigned link is left
// alone: its signature covers the query string.
const again = (url) => (/X-Amz-/i.test(url) ? url : `${url}${url.includes("?") ? "&" : "?"}retry=1`);

/**
 * A photo that loads only when it comes near the screen and does not give up at the first failure: each of `sources`
 * (thumbnail, display copy …) is tried twice, then loadOriginal() — async, the address of the untouched original. If
 * nothing loads it says so in words. onStatus("loading" | "loaded" | "failed") lets the caller offer a retry: remount
 * with a new `key`.
 */
export function Photo({ sources, loadOriginal, alt, className = "", onStatus }) {
  const urls = useRef(sources.filter(Boolean).map((s) => assetUrl(s)).filter((u, i, all) => all.indexOf(u) === i)).current;
  const attempts = useRef(urls.flatMap((u) => [u, again(u)])).current;
  const box = useRef(null);
  const timer = useRef(null);
  const alive = useRef(true);
  const step = useRef(-1);
  const [src, setSrc] = useState(null);
  const [status, setStatus] = useState("loading");
  const notify = useRef(onStatus);
  notify.current = onStatus;

  const finish = (next) => {
    clearTimeout(timer.current);
    setStatus(next);
    notify.current?.(next);
  };

  const show = (url, timeout = LOAD_TIMEOUT_MS) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(advance, timeout);
    setSrc(url);
  };

  async function advance() {
    clearTimeout(timer.current);
    if (!alive.current) return;
    step.current += 1;
    if (step.current < attempts.length) {
      // The second try of one address waits a moment; the first try of the next one does not
      if (step.current % 2 === 0) return show(attempts[step.current]);
      timer.current = setTimeout(() => alive.current && show(attempts[step.current]), RETRY_DELAY_MS);
      return;
    }
    if (step.current > attempts.length || !loadOriginal) return finish("failed");
    try {
      const url = await loadOriginal();
      if (!alive.current) return;
      if (url) show(url, ORIGINAL_TIMEOUT_MS);
      else finish("failed");
    } catch {
      if (alive.current) finish("failed");
    }
  }

  useEffect(() => {
    alive.current = true;
    const start = () => {
      if (step.current === -1) advance();
    };
    let observer = null;
    if (typeof IntersectionObserver === "undefined") start();
    else {
      observer = new IntersectionObserver((entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        observer.disconnect();
        start();
      }, { rootMargin: "300px" });
      observer.observe(box.current);
    }
    return () => {
      alive.current = false;
      observer?.disconnect();
      clearTimeout(timer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <span ref={box} className={`photo photo--${status} ${className}`}>
      {status === "failed" ? (
        <span className="photo__error" role="img" aria-label={`${alt} — could not be loaded`}><ImageOff size={20} aria-hidden="true" /> Photo unavailable</span>
      ) : src && <img key={src} src={src} alt={alt} decoding="async" onLoad={() => finish("loaded")} onError={advance} />}
    </span>
  );
}
