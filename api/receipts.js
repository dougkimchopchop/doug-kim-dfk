// GET  /api/receipts -> { items: [ { id, text, doneLabel } ] }
// POST /api/receipts { text, date? }  (date = "YYYY-MM-DD", defaults to today, New York time)
//
// Receipts are a manual log of things fixed, closed and finished. They live in a
// "Receipts" heading_2 section on the My List page as checked to_dos written
// "{text} — done {Mon D}", the same format api/done.js uses for "Completed".
// list.js hides this section from the Active tab.
const PAGE_ID = process.env.NOTION_PAGE_ID;
const TOKEN = process.env.NOTION_TOKEN;
const APP_KEY = process.env.APP_KEY || '';
const NV = '2022-06-28';
const SECTION = 'Receipts';
const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

async function notion(path, opts = {}) {
  const res = await fetch('https://api.notion.com/v1' + path, {
    ...opts,
    headers: {
      Authorization: 'Bearer ' + TOKEN,
      'Notion-Version': NV,
      'Content-Type': 'application/json',
      ...(opts.headers || {}),
    },
  });
  if (!res.ok) throw new Error('Notion ' + res.status + ': ' + (await res.text()));
  return res.json();
}

async function getAllChildren(blockId) {
  let results = [];
  let cursor = null;
  do {
    const q = cursor ? '?page_size=100&start_cursor=' + cursor : '?page_size=100';
    const data = await notion('/blocks/' + blockId + '/children' + q);
    results = results.concat(data.results);
    cursor = data.has_more ? data.next_cursor : null;
  } while (cursor);
  return results;
}

function plain(rich) {
  return (rich || []).map((r) => r.plain_text).join('');
}

function readBody(req) {
  return new Promise((resolve) => {
    if (req.body) {
      if (typeof req.body === 'string') {
        try { return resolve(JSON.parse(req.body)); } catch { return resolve({}); }
      }
      return resolve(req.body);
    }
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch { resolve({}); } });
  });
}

function dateLabel(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
  if (m) return MONTHS[+m[2] - 1] + ' ' + (+m[3]);
  return new Date().toLocaleDateString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric' });
}

module.exports = async (req, res) => {
  try {
    if (!TOKEN) throw new Error('NOTION_TOKEN env var not set');
    if (!PAGE_ID) throw new Error('NOTION_PAGE_ID env var not set');
    if (APP_KEY && req.headers['x-app-key'] !== APP_KEY) {
      res.status(401).json({ error: 'unauthorized' });
      return;
    }
    const blocks = await getAllChildren(PAGE_ID);
    let inSection = false, headingId = null, afterId = null;
    const items = [];
    for (const b of blocks) {
      if (b.type === 'heading_2') {
        const label = plain(b.heading_2.rich_text).trim();
        inSection = label === SECTION;
        if (inSection) { headingId = b.id; afterId = b.id; }
        continue;
      }
      if (b.type === 'heading_1') { inSection = false; continue; }
      if (inSection && (b.type === 'to_do' || b.type === 'bulleted_list_item')) {
        afterId = b.id;
        const raw = plain(b[b.type].rich_text);
        const m = raw.match(/^([\s\S]*?)\s—\sdone\s(.+)$/);
        items.push({ id: b.id, text: m ? m[1] : raw, doneLabel: m ? m[2] : null });
      }
    }

    if (req.method === 'GET') {
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json({ items });
      return;
    }
    if (req.method !== 'POST') { res.status(405).json({ error: 'GET or POST' }); return; }

    const body = await readBody(req);
    const text = String(body.text || '').trim();
    if (!text) { res.status(400).json({ error: 'empty text' }); return; }
    const block = {
      object: 'block',
      type: 'to_do',
      to_do: { rich_text: [{ type: 'text', text: { content: text + ' — done ' + dateLabel(body.date) } }], checked: true },
    };
    if (!headingId) {
      // First receipt: create the section at the end of the page.
      await notion('/blocks/' + PAGE_ID + '/children', {
        method: 'PATCH',
        body: JSON.stringify({ children: [
          { object: 'block', type: 'heading_2', heading_2: { rich_text: [{ type: 'text', text: { content: SECTION } }] } },
          block,
        ] }),
      });
    } else {
      await notion('/blocks/' + PAGE_ID + '/children', {
        method: 'PATCH',
        body: JSON.stringify({ after: afterId, children: [block] }),
      });
    }
    res.status(200).json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: String((e && e.message) || e) });
  }
};
