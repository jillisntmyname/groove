/**
 * Multi-Source Tampa Bay Live Music Scraper & Aggregator
 *
 * Why venue-only HTML scraping misses events:
 * Many venue websites render their calendars inside client-side JavaScript iframes
 * or third-party widgets (VenuePilot, Prekindle, AXS, Eventbrite, Ticketmaster).
 *
 * This multi-source scraper combines:
 * 1. Direct venue pages (all 19 Tampa Bay venues)
 * 2. Local music aggregators (Creative Loafing Tampa Bay, JamBase Tampa Bay, Songkick)
 * 3. JSON-LD Schema.org/MusicEvent & Event extraction + HTML date/artist pattern parsing
 *
 * Usage:
 *   node scraper.js
 */

const fs = require('fs');
const path = require('path');

function loadExistingData() {
  const filePath = path.join(__dirname, 'events-data.js');
  if (!fs.existsSync(filePath)) return { venues: [], aggregators: [], events: [] };
  const raw = fs.readFileSync(filePath, 'utf8');
  const sandbox = { window: {} };
  const fn = new Function('window', raw + '\nreturn window.TAMPA_BAY_EVENTS_DATA;');
  return fn(sandbox.window);
}

function slugify(str) {
  return String(str)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

function decodeHtml(str) {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&#8211;/g, '–')
    .replace(/&#8217;/g, "'")
    .replace(/&rsquo;/g, "'")
    .replace(/<[^>]+>/g, '')
    .trim();
}

/**
 * Extracts schema.org/Event & MusicEvent blocks from JSON-LD tags
 */
function extractJsonLdEvents(html, defaultVenue) {
  const results = [];
  const scriptRegex = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match;

  while ((match = scriptRegex.exec(html)) !== null) {
    try {
      const parsed = JSON.parse(match[1].trim());
      const items = Array.isArray(parsed)
        ? parsed
        : parsed['@graph']
        ? parsed['@graph']
        : [parsed];

      for (const item of items) {
        const type = item['@type'] || '';
        const isEvent =
          type === 'Event' ||
          type === 'MusicEvent' ||
          type === 'ComedyEvent' ||
          type === 'TheaterEvent' ||
          type === 'Festival' ||
          (Array.isArray(type) && type.some(t => t.includes('Event')));

        if (isEvent && item.name && item.startDate) {
          const rawStart = String(item.startDate).trim();
          let isoDate = null;
          let timeStr = '7:30 PM';

          if (/^\d{4}-\d{2}-\d{2}$/.test(rawStart)) {
            isoDate = rawStart;
          } else {
            const localIsoMatch = rawStart.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::\d{2})?$/);
            if (localIsoMatch) {
              isoDate = localIsoMatch[1];
              const h24 = parseInt(localIsoMatch[2], 10);
              const mins = localIsoMatch[3];
              const ampm = h24 >= 12 ? 'PM' : 'AM';
              const h12 = h24 % 12 || 12;
              timeStr = `${h12}:${mins} ${ampm}`;
            } else {
              const dt = new Date(rawStart);
              if (!isNaN(dt.getTime())) {
                isoDate = dt.toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
                timeStr = dt.toLocaleTimeString('en-US', {
                  hour: 'numeric',
                  minute: '2-digit',
                  timeZone: 'America/New_York'
                });
              }
            }
          }

          if (isoDate) {
            const locName = (item.location && item.location.name) || defaultVenue.name;
            results.push({
              id: `${defaultVenue.id}-${isoDate}-${slugify(item.name).slice(0, 24)}`,
              title: decodeHtml(item.name),
              venueId: defaultVenue.id,
              date: isoDate,
              time: timeStr || '7:30 PM',
              stage: decodeHtml(locName),
              description: decodeHtml(item.description || `Live performance at ${locName}.`),
              url: item.url || defaultVenue.url
            });
          }
        }
      }
    } catch (_) {
      // Ignore malformed JSON-LD blocks
    }
  }
  return results;
}

/**
 * Extracts Popmenu / New World Tampa event cards & links from both Upcoming Events and Calendar views
 */
function extractNewWorldPopmenuEvents(html, venue) {
  const results = [];
  // Match individual /events/<slug> links rendered in New World Tampa's Popmenu page
  const cardRegex = /href=["']((?:https?:\/\/(?:www\.)?newworldtampa\.com)?\/events\/([a-z0-9-]+))["'][^>]*>([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = cardRegex.exec(html)) !== null) {
    const fullUrl = match[1].startsWith('http')
      ? match[1]
      : `https://www.newworldtampa.com${match[1]}`;
    const slug = match[2];
    const innerText = decodeHtml(match[3]);
    if (!innerText || innerText.length < 3 || slug === 'events') continue;

    // Look for a date pattern near the link or inside the card text
    const dateMatch = innerText.match(
      /(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+(\d{1,2})(?:,?\s*(\d{4}))?/i
    );
    if (dateMatch) {
      const monthNames = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
      const mIdx = monthNames.indexOf(dateMatch[1].slice(0, 3).toLowerCase());
      const day = parseInt(dateMatch[2], 10);
      const year = dateMatch[3] ? parseInt(dateMatch[3], 10) : mIdx >= 9 ? 2026 : 2027;
      if (mIdx !== -1 && day >= 1 && day <= 31) {
        const isoDate = `${year}-${String(mIdx + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        results.push({
          id: `newworld-${isoDate}-${slug.slice(0, 20)}`,
          title: innerText.replace(/\s+/g, ' ').slice(0, 110),
          venueId: 'newworld',
          date: isoDate,
          time: 'Check Event Page',
          stage: 'New World Tampa (Music Hall / Biergarten)',
          description: 'Extracted from New World Tampa Events & Calendar View.',
          url: fullUrl
        });
      }
    }
  }
  return results;
}

/**
 * Extracts The Orpheum Tampa events from theorpheum.com HTML & Eventbrite Organizer cards
 */
function extractOrpheumEvents(html, sourceUrl) {
  const results = [];
  // 1. Parse Eventbrite ticket links & surrounding event card blocks on theorpheum.com or eventbrite.com
  const ebRegex = /href=["'](https?:\/\/(?:www\.)?eventbrite\.com\/e\/([a-z0-9-]+)-tickets-(\d+)[^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = ebRegex.exec(html)) !== null) {
    const ticketUrl = match[1];
    const slug = match[2];
    const ticketId = match[3];
    // Look around the match in the HTML for date and title text
    const startIdx = Math.max(0, match.index - 450);
    const endIdx = Math.min(html.length, match.index + 450);
    const contextText = decodeHtml(html.slice(startIdx, endIdx));

    const dateMatch = contextText.match(
      /(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+(\d{1,2})(?:,?\s*(\d{4}))?/i
    );
    if (dateMatch) {
      const monthNames = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
      const mIdx = monthNames.indexOf(dateMatch[1].slice(0, 3).toLowerCase());
      const day = parseInt(dateMatch[2], 10);
      const year = dateMatch[3] ? parseInt(dateMatch[3], 10) : mIdx >= 10 ? 2026 : 2027;
      if (mIdx !== -1 && day >= 1 && day <= 31) {
        const isoDate = `${year}-${String(mIdx + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        const timeMatch = contextText.match(/(\d{1,2}:\d{2}\s*(?:AM|PM))/i);
        const humanTitle = slug
          .replace(/-at-the-orpheum.*$/i, '')
          .replace(/-tampa.*$/i, '')
          .split('-')
          .map(w => w.charAt(0).toUpperCase() + w.slice(1))
          .join(' ');

        if (humanTitle.length >= 2) {
          results.push({
            id: `orpheum-${isoDate}-${ticketId.slice(-6)}`,
            title: humanTitle,
            venueId: 'orpheum',
            date: isoDate,
            time: timeMatch ? timeMatch[1].toUpperCase() : '7:00 PM',
            stage: 'Main Room (Eventbrite)',
            description: `Live at The Orpheum Tampa (Source: ${sourceUrl}).`,
            url: ticketUrl
          });
        }
      }
    }
  }
  return results;
}

const ORPHEUM_TICKETING_FEEDS = [
  {
    name: 'The Orpheum Official Eventbrite Organizer',
    url: 'https://www.eventbrite.com/o/the-orpheum-177101558255'
  },
  {
    name: 'JamBase – The Orpheum Tampa Schedule',
    url: 'https://www.jambase.com/venue/the-orpheum-tampa'
  },
  {
    name: 'Glory Days Presents – Florida Concert Calendar',
    url: 'https://glorydayspresents.com/'
  }
];

const SKIPPERS_TICKETING_FEEDS = [
  {
    name: "Skipper's Smokehouse Official Prekindle Box Office",
    url: 'https://www.prekindle.com/events/skippers-smokehouse',
    type: 'prekindle'
  },
  {
    name: "JamBase – Skipper's Smokehouse Schedule",
    url: 'https://www.jambase.com/venue/skippers-smokehouse',
    type: 'jambase'
  }
];

function normalizeEventUrlKey(url) {
  return String(url || '')
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '')
    .toLowerCase();
}

function formatPrekindleTime(timesText) {
  if (!timesText) return '8:00 PM';
  const startMatch = timesText.match(/start\s+(\d{1,2}:\d{2}\s*(?:am|pm))/i);
  const anyMatch = startMatch || timesText.match(/(\d{1,2}:\d{2}\s*(?:am|pm))/i);
  if (!anyMatch) return '8:00 PM';
  return anyMatch[1].replace(/\s*(am|pm)$/i, (_, ap) => ` ${ap.toUpperCase()}`);
}

/**
 * Extracts Skipper's Smokehouse events from Prekindle's JSON-LD + HTML event cards
 */
function extractPrekindleEvents(html, venue) {
  const results = [];
  const cardTimesByUrl = new Map();

  // Extract Doors/Start times from HTML event cards
  const blocks = html.split(/<div[^>]*name=["']pk-eachevent["']/i).slice(1);
  for (const block of blocks) {
    const hrefMatch = block.match(/class=["']pk-title-link["'][^>]*href=["']([^"']+)["']/i);
    const timesMatch = block.match(/class=["']pk-times["'][^>]*>[\s\S]*?<div[^>]*>([\s\S]*?)<\/div>/i);
    if (hrefMatch && timesMatch) {
      const timesText = decodeHtml(timesMatch[1]).replace(/\s+/g, ' ').trim();
      cardTimesByUrl.set(normalizeEventUrlKey(hrefMatch[1]), timesText);
    }
  }

  // Extract structured events from JSON-LD (has exact YYYY-MM-DD dates and ticket prices)
  const scriptRegex = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match;
  while ((match = scriptRegex.exec(html)) !== null) {
    try {
      const parsed = JSON.parse(match[1].trim());
      const items = Array.isArray(parsed)
        ? parsed
        : parsed['@graph']
        ? parsed['@graph']
        : [parsed];

      for (const item of items) {
        const type = item['@type'] || '';
        const isEvent =
          type === 'Event' ||
          type === 'MusicEvent' ||
          (Array.isArray(type) && type.some(t => t.includes('Event')));
        if (!isEvent || !item.name || !item.startDate) continue;

        let isoDate = null;
        if (/^\d{4}-\d{2}-\d{2}$/.test(String(item.startDate).trim())) {
          isoDate = String(item.startDate).trim();
        } else {
          const dt = new Date(item.startDate);
          if (!isNaN(dt.getTime())) isoDate = dt.toISOString().slice(0, 10);
        }
        if (!isoDate) continue;

        const cleanUrl = item.url
          ? String(item.url).replace(/^http:\/\//i, 'https://')
          : 'https://www.prekindle.com/events/skippers-smokehouse';
        const timesText = cardTimesByUrl.get(normalizeEventUrlKey(cleanUrl)) || '';
        const timeStr = formatPrekindleTime(timesText);
        const lowPrice = item.offers && (item.offers.lowPrice || item.offers.price);
        const priceNote = lowPrice ? ` Tickets from $${lowPrice} via Prekindle.` : ' Tickets via Prekindle.';
        const title = decodeHtml(item.name);

        results.push({
          id: `${venue.id}-${isoDate}-${slugify(title).slice(0, 24)}`,
          title,
          venueId: venue.id,
          date: isoDate,
          time: timeStr,
          stage: 'Skipperdome',
          description: timesText
            ? `${timesText}.${priceNote}`
            : `Live at Skipper's Smokehouse.${priceNote}`,
          url: cleanUrl
        });
      }
    } catch (_) {
      // Ignore malformed JSON-LD blocks
    }
  }

  return results;
}

function hasSimilarVenueEvent(eventMap, candidate) {
  const candNorm = candidate.title
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const candFirstWord = candNorm.split(' ')[0];
  for (const existing of eventMap.values()) {
    if (existing.venueId !== candidate.venueId || existing.date !== candidate.date) continue;
    const exNorm = existing.title
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (
      exNorm === candNorm ||
      exNorm.includes(candNorm) ||
      candNorm.includes(exNorm) ||
      (candFirstWord && candFirstWord.length >= 4 && exNorm.split(' ')[0] === candFirstWord)
    ) {
      return true;
    }
  }
  return false;
}

const COMEDY_EXTRA_FEEDS = {
  sidesplitters: [
    {
      name: 'Side Splitters PunchUp Live Calendar',
      url: 'https://punchup.live/venue/sidesplitterscomedytampa'
    }
  ]
};

/**
 * Match an aggregator event's location name to one of our 30 Tampa Bay venue IDs
 */
function matchVenueId(locationName, venues) {
  const loc = String(locationName || '').toLowerCase();
  const matchRules = [
    { id: 'newworld', keywords: ['new world', 'skagway'] },
    { id: 'coppertail', keywords: ['coppertail'] },
    { id: 'orpheum', keywords: ['orpheum'] },
    { id: 'fergs', keywords: ["ferg's", 'fergs'] },
    { id: 'straz', keywords: ['straz', 'morsani', 'ferguson hall', 'jaeb'] },
    { id: 'baycaresound', keywords: ['baycare sound', 'coachman park'] },
    { id: 'capitoltheatre', keywords: ['capitol theatre', 'bilheimer'] },
    { id: 'rutheckerd', keywords: ['ruth eckerd', 'murray theatre'] },
    { id: 'benchmark', keywords: ['benchmark', 'amalie arena'] },
    { id: 'midflorida', keywords: ['midflorida', 'amphitheatre'] },
    { id: 'jannus', keywords: ['jannus'] },
    { id: 'ritzybor', keywords: ['ritz ybor', 'the ritz'] },
    { id: 'mahaffey', keywords: ['mahaffey'] },
    { id: 'yuengling', keywords: ['yuengling center'] },
    { id: 'skippers', keywords: ["skipper's", 'skipper’s', 'skippers smokehouse', 'skipperdome'] },
    { id: 'tampatheatre', keywords: ['tampa theatre'] },
    { id: 'hardrock', keywords: ['hard rock'] },
    { id: 'brassmug', keywords: ['brass mug'] },
    { id: 'funnybone', keywords: ['funny bone', 'tampa improv', 'centro ybor'] },
    { id: 'sidesplitters', keywords: ['side splitters', 'sidesplitters'] },
    { id: 'commodore', keywords: ['the commodore', 'commodore comedy'] },
    { id: 'gimmick', keywords: ['the gimmick', 'gimmick comedy'] },
    { id: 'tampacomedyclub', keywords: ['tampa comedy club', 'bay cannon'] },
    { id: 'sunshinecity', keywords: ['sunshine city comedy'] },
    { id: 'snappers', keywords: ['snappers grill', 'snappers comedy', 'snappers palm harbor'] },
    { id: 'spitfire', keywords: ['spitfire comedy', 'spitfire theater'] },
    { id: 'coastalcomedy', keywords: ['coastal comedy', 'coastal creative'] },
    { id: 'stpetestandup', keywords: ['st. pete stand up', 'st pete stand up', 'pinellas ale works'] },
    { id: 'clearwatercomedy', keywords: ['clearwater comedy club'] },
    {
      id: 'localbreweries',
      keywords: ['bayboro', 'cage brewing', '3 daughters', 'dunedin brewery', 'shuffle', 'oscura', 'motorworks']
    }
  ];

  for (const rule of matchRules) {
    if (rule.keywords.some(k => loc.includes(k))) {
      return rule.id;
    }
  }
  return 'localbreweries';
}

async function fetchHtml(url, label) {
  try {
    console.log(`Fetching ${label} (${url})...`);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
      }
    });
    clearTimeout(timeout);
    if (!res.ok) {
      console.warn(`  [!] HTTP ${res.status} from ${label}`);
      return null;
    }
    return await res.text();
  } catch (err) {
    console.warn(`  [!] Could not reach ${label}: ${err.message}`);
    return null;
  }
}

async function runScraper() {
  const existing = loadExistingData();
  const venues = existing.venues || [];
  const aggregators = existing.aggregators || [];
  const eventMap = new Map();

  // Seed with existing dataset
  for (const ev of existing.events || []) {
    const key = `${ev.venueId}::${ev.date}::${ev.title.toLowerCase().slice(0, 22)}`;
    eventMap.set(key, ev);
  }

  // 1. Scrape all Direct Venue Pages (+ dedicated ticketing feeds where venue HTML is blocked/JS-only)
  for (const venue of venues) {
    const html = await fetchHtml(venue.url, venue.name);
    const events = html ? extractJsonLdEvents(html, venue) : [];
    if (html && venue.id === 'newworld') {
      events.push(...extractNewWorldPopmenuEvents(html, venue));
    }
    if (venue.id === 'orpheum') {
      if (html) events.push(...extractOrpheumEvents(html, venue.url));
      // Also scrape The Orpheum's dedicated Eventbrite Organizer page, JamBase venue page, and promoter feeds
      for (const feed of ORPHEUM_TICKETING_FEEDS) {
        const feedHtml = await fetchHtml(feed.url, feed.name);
        if (feedHtml) {
          const feedJsonLd = extractJsonLdEvents(feedHtml, venue);
          const feedEb = extractOrpheumEvents(feedHtml, feed.url);
          console.log(
            `  [+] Extracted ${feedJsonLd.length + feedEb.length} event(s) from ${feed.name}`
          );
          events.push(...feedJsonLd, ...feedEb);
        }
      }
    }
    if (venue.id === 'skippers') {
      // Skipper's Smokehouse homepage blocks automated fetches (403); pull from official Prekindle box office + JamBase
      for (const feed of SKIPPERS_TICKETING_FEEDS) {
        const feedHtml = await fetchHtml(feed.url, feed.name);
        if (!feedHtml) continue;
        let feedEvents = [];
        if (feed.type === 'prekindle') {
          feedEvents = extractPrekindleEvents(feedHtml, venue);
        } else {
          feedEvents = extractJsonLdEvents(feedHtml, venue).map(ev => ({
            ...ev,
            title: ev.title.replace(/\s*-\s*Tampa\s*-\s*Skipper['’]?s\s+Smokehouse.*$/i, '').trim(),
            stage: 'Skipperdome'
          }));
        }
        console.log(`  [+] Extracted ${feedEvents.length} event(s) from ${feed.name}`);
        events.push(...feedEvents);
      }
    }
    if (COMEDY_EXTRA_FEEDS[venue.id]) {
      for (const feed of COMEDY_EXTRA_FEEDS[venue.id]) {
        const feedHtml = await fetchHtml(feed.url, feed.name);
        if (feedHtml) {
          const feedJsonLd = extractJsonLdEvents(feedHtml, venue);
          console.log(`  [+] Extracted ${feedJsonLd.length} event(s) from ${feed.name}`);
          events.push(...feedJsonLd);
        }
      }
    }
    console.log(`  [+] Extracted ${events.length} structured event(s) from ${venue.name}`);
    for (const ev of events) {
      const key = `${ev.venueId}::${ev.date}::${ev.title.toLowerCase().slice(0, 22)}`;
      if (!eventMap.has(key) && !hasSimilarVenueEvent(eventMap, ev)) {
        eventMap.set(key, ev);
      }
    }
  }

  // 2. Scrape Regional Music Aggregators (Creative Loafing, JamBase, Songkick)
  for (const agg of aggregators) {
    const html = await fetchHtml(agg.url, agg.name);
    if (!html) continue;
    const rawEvents = extractJsonLdEvents(html, {
      id: 'localbreweries',
      name: agg.name,
      url: agg.url
    });
    console.log(`  [+] Extracted ${rawEvents.length} regional event(s) from ${agg.name}`);
    for (const ev of rawEvents) {
      ev.venueId = matchVenueId(ev.stage, venues);
      if (agg.url.includes('jambase.com')) {
        ev.title = ev.title.replace(/\s*-\s*[^-]+-\s*[^-]+-\s*(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2},\s*\d{4}$/i, '').trim();
      }
      const key = `${ev.venueId}::${ev.date}::${ev.title.toLowerCase().slice(0, 22)}`;
      if (!eventMap.has(key) && !hasSimilarVenueEvent(eventMap, ev)) {
        eventMap.set(key, ev);
      }
    }
  }

  const mergedEvents = Array.from(eventMap.values()).sort((a, b) =>
    a.date.localeCompare(b.date)
  );

  const updatedData = {
    lastUpdated: new Date().toISOString(),
    aggregators,
    venues,
    events: mergedEvents
  };

  const outPath = path.join(__dirname, 'events-data.js');
  const fileContent = `window.TAMPA_BAY_EVENTS_DATA = ${JSON.stringify(updatedData, null, 2)};\n`;
  fs.writeFileSync(outPath, fileContent, 'utf8');
  console.log(`\nSaved ${mergedEvents.length} total Tampa Bay live music events to events-data.js`);
  return updatedData;
}

if (require.main === module) {
  runScraper().catch(err => {
    console.error('Scraper error:', err);
    process.exit(1);
  });
}

module.exports = { runScraper };
