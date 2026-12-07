// app/api/calendar/route.js
export const runtime = 'nodejs';

import { createEvent, createEvents } from 'ics';
import { getSupabaseAdmin } from '@/lib/supabase/admin';

export async function GET(req) {
  try {
    const supabase = getSupabaseAdmin();

    const { data: gigs, error: dbError } = await supabase
      .from('concerts')
      .select('id,act,date,venue,location,comments,status,start,end,url,source')
      // Only manually entered gigs go into the calendar feed; gigs imported
      // from the Protokoll app (source = 'protokoll') are excluded.
      .or('source.is.null,source.neq.protokoll')
      .order('date', { ascending: true });

    if (dbError) {
      return new Response('Failed to fetch gigs', { status: 500 });
    }

    // Defaults for gigs without start and/or end time
    const DEFAULT_START = [20, 0]; // 20:00
    const DEFAULT_END = [22, 30]; // 22:30

    // 'HH:mm' or 'HH:mm:ss' -> [h, m], or null if missing/invalid
    const parseTime = (t) => {
      if (!t) return null;
      const [h, m = '0'] = String(t).split(':');
      const hh = parseInt(h, 10);
      const mm = parseInt(m, 10);
      if (Number.isNaN(hh) || Number.isNaN(mm)) return null;
      return [hh, mm];
    };

    const events = gigs.map((gig) => {
      // --- CHANGED: parse date & times without UTC mixing, handle cross-midnight ---
      // date expected as 'YYYY-MM-DD'
      const [Y, M, D] = String(gig.date).split('-').map(Number);

      const startTime = parseTime(gig.start);
      const [startHour, startMin] = startTime || DEFAULT_START;

      let endTime = parseTime(gig.end);
      if (!endTime) {
        // Default end 22:30, unless the gig starts at/after 22:30 -> +2h
        const startsBeforeDefaultEnd =
          startHour * 60 + startMin < DEFAULT_END[0] * 60 + DEFAULT_END[1];
        endTime = startsBeforeDefaultEnd ? DEFAULT_END : null;
      }
      const endParts = endTime;

      const eventStart = [Y, M, D, startHour, startMin];

      const event = {
        title: `${gig.status === "fix" ? '' : '(offen) '}${gig.act}${gig.location ? `, ${gig.location}` : ''}`.trim(),
        description: gig.comments || '',
        location: [gig.venue, gig.location].filter(Boolean).join(', '),
        start: eventStart,
        productId: '//res//Calendar 1.0//EN',
      };

      if (gig.url) {
        event.url = gig.url;
      }

      if (endParts) {
        const [endHour, endMin] = endParts;

        let h = endHour - startHour;
        let m = endMin - startMin;

        if (m < 0) { h -= 1; m += 60; }
        if (h < 0) { h += 24; } // cross-midnight (e.g., 23:00 -> 01:00)

        event.duration = { hours: h, minutes: m };
      } else {
        event.duration = { hours: 2 };
      }

      return event;
    });

    // Drop individually invalid events so one bad gig can't break the whole feed
    const validEvents = events.filter((event, i) => {
      const { error: evError } = createEvent(event);
      if (evError) {
        console.error('[calendar] skipping invalid gig', gigs[i]?.id, evError);
        return false;
      }
      return true;
    });

    const { error, value } = createEvents(validEvents);
    if (error) {
      return new Response('Failed to generate ICS', { status: 500 });
    }

    return new Response(value, {
      headers: {
        'Content-Type': 'text/calendar; charset=utf-8',
        'Content-Disposition': 'inline; filename="calendar.ics"',
        'Cache-Control': 'public, max-age=300, s-maxage=300',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (e) {
    console.error(e);
    return new Response('Internal server error', { status: 500 });
  }
}

