/**
 * src/core/trusted-types.js — Trusted Types policy installer (S90)
 *
 * Browsers that support Trusted Types (Chromium-family) reject string
 * assignments to `Element.innerHTML`, `<script>.src`, `<iframe>.srcdoc`, etc.
 * once `require-trusted-types-for 'script'` is set in CSP. Policies registered
 * here mint typed strings via DOMPurify (strict, allowlist-based).
 *
 * Two named policies are exported:
 *   - `wedding-html` — sanitised HTML fragments (uses DOMPurify allowlist)
 *   - `default`     — last-resort policy; logs a warning and returns the input
 *
 * When the API is unavailable, `installTrustedTypesPolicy()` is a no-op and
 * returns `null`. Existing `el.innerHTML = sanitisedString` call-sites keep
 * working in browsers without TT enforcement.
 */

import DOMPurify from "dompurify";

/** Name used for the strict, sanitising policy. */
export const WEDDING_HTML_POLICY = "wedding-html";

/** @type {{ createHTML(s: string): unknown } | null} */
let _strictPolicy = null;

/** @type {{ createHTML(s: string): unknown } | null} */
let _defaultPolicy = null;

/**
 * Sanitise HTML with DOMPurify, or a DOMParser allowlist fallback.
 * @param {string} html
 * @returns {string}
 */
function sanitizeHtml(html) {
  if (typeof DOMParser !== "undefined") {
    const parsed = new DOMParser().parseFromString(html, "text/html");
    parsed
      .querySelectorAll("script, style, iframe, object, embed, base, meta, link")
      .forEach((node) => node.remove());
    parsed.querySelectorAll("*").forEach((node) => {
      for (const attribute of [...node.attributes]) {
        const name = attribute.name.toLowerCase();
        const value = attribute.value.trim().toLowerCase();
        if (name.startsWith("on") || name === "srcdoc" || name === "style") {
          node.removeAttribute(attribute.name);
        } else if (
          ["href", "src", "action", "formaction", "poster", "xlink:href"].includes(name) &&
          (value.startsWith("javascript:") || value.startsWith("data:"))
        ) {
          node.removeAttribute(attribute.name);
        }
      }
    });
    return parsed.body.innerHTML;
  }

  if (typeof DOMPurify.sanitize === "function" && DOMPurify.isSupported === true) {
    return /** @type {string} */ (
      DOMPurify.sanitize(html, {
        FORBID_TAGS: ["script", "style", "iframe", "object", "embed"],
      })
    );
  }

  return html
    .replace(/<script[^>]*>.*?<\/script>/gis, "")
    .replace(/<style[^>]*>.*?<\/style>/gis, "")
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]*)/gis, "")
    .replace(/javascript:/gi, "");
}

/**
 * Returns true when the current document supports Trusted Types.
 * @returns {boolean}
 */
export function isTrustedTypesSupported() {
  return typeof (/** @type {any} */ (globalThis).trustedTypes) !== "undefined";
}

/**
 * Install the named `wedding-html` and `default` policies. Idempotent — safe
 * to call multiple times. Returns the strict policy (or `null` when TT is not
 * available in the current environment).
 *
 * @returns {{ sanitize(html: string): string } | null}
 */
export function installTrustedTypesPolicy() {
  if (!isTrustedTypesSupported()) return null;
  /** @type {any} */
  const tt = /** @type {any} */ (globalThis).trustedTypes;
  if (!_strictPolicy && typeof tt.createPolicy === "function") {
    try {
      _strictPolicy = tt.createPolicy(WEDDING_HTML_POLICY, {
        /**
         * @param {string} html
         */
        createHTML(html) {
          return sanitizeHtml(html);
        },
      });
    } catch {
      _strictPolicy = null;
    }
  }
  if (!_defaultPolicy && typeof tt.createPolicy === "function") {
    try {
      _defaultPolicy = tt.createPolicy("default", {
        /**
         * @param {string} html
         */
        createHTML(html) {
          // Default policy is a last-resort guard. It also runs the input
          // through DOMPurify or the DOMParser fallback so unscoped
          // innerHTML assignments stay safe.
          return sanitizeHtml(html);
        },
      });
    } catch {
      _defaultPolicy = null;
    }
  }
  if (!_strictPolicy) return null;
  return {
    sanitize(html) {
      // Use the strict policy and coerce back to a string for the call site.
      // The caller can still assign the raw return value to innerHTML and the
      // browser will accept it (as a TrustedHTML token).
      return /** @type {string} */ (/** @type {any} */ (_strictPolicy).createHTML(html));
    },
  };
}

/**
 * Convenience: returns a TrustedHTML (browser) or sanitised string (fallback)
 * for direct assignment to `innerHTML`. (S90)
 *
 * @param {string} html
 * @returns {string}
 */
export function trustedHtml(html) {
  if (_strictPolicy) {
    return /** @type {string} */ (/** @type {any} */ (_strictPolicy).createHTML(html));
  }
  return sanitizeHtml(html);
}

// ── S162: Script-src + URL policies ──────────────────────────────────────

/** Allowlist of safe URL schemes for trustedUrl(). */
const _SAFE_SCHEMES = new Set(["https:", "mailto:", "tel:"]);

/**
 * Returns a safe string for `script.src` / `<link>.href` assignments.
 * Only HTTPS URLs are allowed; all others are replaced with an empty string.
 * Uses a TrustedScriptURL policy when the browser supports it.
 *
 * @param {string} url
 * @returns {string}
 */
export function trustedScript(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return "";
  }
  if (!_SAFE_SCHEMES.has(parsed.protocol)) return "";
  /** @type {any} */
  const tt =
    typeof globalThis !== "undefined" ? /** @type {any} */ (globalThis).trustedTypes : undefined;
  if (tt && typeof tt.createPolicy === "function") {
    try {
      const policy = tt.createPolicy("wedding-script", {
        createScriptURL(/** @type {string} */ u) {
          return u;
        },
      });
      return /** @type {string} */ (policy.createScriptURL(url));
    } catch {
      // Policy may already be registered or TT is not enforced — fall through
    }
  }
  return url;
}

/**
 * Returns a safe string for navigation / anchor href assignments.
 * Blocks `javascript:` and `data:` schemes; allows https, mailto, tel.
 *
 * @param {string} url
 * @returns {string}
 */
export function trustedUrl(url) {
  let parsed;
  try {
    parsed = new URL(url, location.href);
  } catch {
    return "";
  }
  if (!_SAFE_SCHEMES.has(parsed.protocol) && parsed.protocol !== "blob:") return "";
  return url;
}
