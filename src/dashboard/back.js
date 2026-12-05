// Where a Save button takes you: back to the page you opened the form from (the
// Inbox, a filtered list, an order), not the form again. The form carries that
// page in a hidden "back" field, so it survives a refused save shown again.
import { html } from './html.js';

/**
 * `path` if it's one of this dashboard's own pages and not the form itself, else
 * `fallback`. Never another site, the "who are you" page or a "new …" form.
 */
export function backTo(path, { self, fallback }) {
  path = String(path || '');
  if (!/^\/(?![/\\])/.test(path)) return fallback;
  const pathname = path.split(/[?#]/)[0];
  if (pathname === self || pathname === '/who' || pathname.endsWith('/new')) return fallback;
  return path;
}

/** The page that led here: a re-shown form's own field, ?back=, or the browser's Referer (same site only), without its "saved" message. */
export function cameFrom(ctx) {
  const given = ctx.form?.get('back') || ctx.url.searchParams.get('back');
  if (given) return given;
  try {
    const ref = new URL(ctx.headers?.referer);
    if (ref.host !== ctx.headers.host) return null;
    ref.searchParams.delete('ok');
    return ref.pathname + ref.search;
  } catch {
    return null;
  }
}

/** The hidden field that goes in the form; `self` is the form page's path. Empty when there's no better page: the save then picks its usual one. */
export const backField = (ctx, { self }) => html`<input type="hidden" name="back" value="${backTo(cameFrom(ctx), { self, fallback: '' })}">`;

/** Where to send the browser after the save, with the "saved" message; `fallback` is the save's usual page. */
export const savedTo = (ctx, where, msg) => withOk(backTo(ctx.form.get('back'), where), msg);

/** `path` with ?ok=msg added (before any #anchor). */
export function withOk(path, msg) {
  const [base, hash] = path.split('#');
  return `${base}${base.includes('?') ? '&' : '?'}ok=${encodeURIComponent(msg)}${hash ? `#${hash}` : ''}`;
}
