/**
 * Reads Amazon's search results in a private (incognito) browser window: no
 * sign-in, no history, thrown away afterwards, with the delivery address set to
 * a postcode in that country. Without the postcode, amazon.de and amazon.com
 * rank for delivery to wherever the server is, and our listings barely show.
 *
 * If Amazon asks whether it's talking to a robot, that's the end of it for that
 * marketplace today: the check is recorded as not done. Nothing here tries to
 * answer or get round that question.
 */
export const MARKETS = {
  UK: { host: 'www.amazon.co.uk', postcode: 'SW1A 1AA', shown: /SW1A/i },
  DE: { host: 'www.amazon.de', postcode: '10115', shown: /10115/ },
  US: { host: 'www.amazon.com', postcode: '10001', shown: /10001/ },
};

/** Amazon won't answer: stop asking for this marketplace. */
export class Refused extends Error {}

const RESULT = '[data-component-type="s-search-result"]';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Runs inside the page. Ads are marked so they're never counted as a ranking.
function readPage(selector) {
  const seen = (el) => !!el && el.offsetParent !== null;
  return {
    robot: !!document.querySelector('form[action*="aptcha"]') || /robot check/i.test(document.title),
    deliver: (document.querySelector('#glow-ingress-block')?.innerText || '').replace(/\s+/g, ' ').trim(),
    items: [...document.querySelectorAll(selector)]
      .filter((e) => e.dataset.asin)
      .map((e) => ({ asin: e.dataset.asin.toUpperCase(), ad: /\bAdHolder\b/.test(e.className) || !!e.querySelector('a[href*="/sspa/"], .puis-sponsored-label-text') })),
    none: /no results for|keine ergebnisse für/i.test(document.querySelector('.s-main-slot, #search')?.innerText || ''),
    next: seen(document.querySelector('a.s-pagination-next')),
  };
}

/** Opens a private window on one marketplace: { search(keyword, page), close() }. */
export async function openSearch(browser, market, { settleMs = 2000, timeoutMs = 45_000 } = {}) {
  const m = MARKETS[market];
  const context = await browser.createBrowserContext(); // a private window of its own
  const page = await context.newPage();
  await page.setViewport({ width: 1366, height: 900 });
  let located = false;

  const look = () => page.evaluate(readPage, RESULT);

  async function load(url) {
    const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    const status = res?.status() ?? 0;
    // The results arrive in pieces: wait until there are some and no more are coming.
    let now = await look();
    const until = Date.now() + timeoutMs;
    for (let before = -1; !now.robot && !now.none && Date.now() < until; ) {
      if (now.items.length && now.items.length === before) break;
      if (status >= 400 && !now.items.length) break;
      before = now.items.length;
      await sleep(settleMs);
      now = await look();
    }
    if (now.robot) throw new Refused('Amazon asked to check it wasn’t a robot');
    if (status === 429 || status === 503) throw new Refused(`Amazon turned the request away (${status})`);
    if (!now.items.length && !now.none) throw new Error(`The results didn’t load${status >= 400 ? ` (${status})` : ''}`);
    return now;
  }

  async function setPostcode(url) {
    await load(url);
    const reject = await page.$('#sp-cc-rejectall-link');
    if (reject) {
      await reject.click();
      await sleep(settleMs);
    }
    await page.click('#nav-global-location-popover-link');
    await page.waitForSelector('#GLUXZipUpdateInput', { visible: true, timeout: 15_000 });
    await page.type('#GLUXZipUpdateInput', m.postcode, { delay: 40 });
    await page.click('#GLUXZipUpdate input');
    await sleep(settleMs * 2);
  }

  return {
    async search(keyword, pageNo = 1) {
      const url = `https://${m.host}/s?k=${encodeURIComponent(keyword)}${pageNo > 1 ? `&page=${pageNo}` : ''}`;
      if (!located) {
        try {
          await setPostcode(url);
        } catch (err) {
          if (err instanceof Refused) throw err;
          throw new Error(`Couldn’t set the delivery postcode: ${err.message}`);
        }
      }
      const now = await load(url);
      // Results for the wrong country would look like a collapse in ranking.
      if (!m.shown.test(now.deliver)) throw new Error(`Amazon was showing results for “${now.deliver || 'an unknown place'}”, not ${m.postcode}`);
      located = true;
      return now;
    },
    close: () => context.close().catch(() => {}),
  };
}
