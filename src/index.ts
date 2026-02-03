import { createAgent } from '@lucid-agents/core';
import { http } from '@lucid-agents/http';
import { createAgentApp } from '@lucid-agents/hono';
import { payments, paymentsFromEnv } from '@lucid-agents/payments';
import { analytics, getSummary, getAllTransactions, exportToCSV } from '@lucid-agents/analytics';
import { z } from 'zod';
import { readFileSync } from 'fs';

const EONET_BASE = 'https://eonet.gsfc.nasa.gov/api/v3';

const agent = await createAgent({
  name: 'natural-events-intel',
  version: '1.0.0',
  description: 'Real-time natural events intelligence from NASA EONET - wildfires, floods, storms, volcanoes, and more. B2A optimized for emergency response agents, news aggregators, and risk assessment.',
})
  .use(http())
  .use(payments({ config: paymentsFromEnv() }))
  .use(analytics())
  .build();

const { app, addEntrypoint } = await createAgentApp(agent);

// === HELPER: Fetch JSON from NASA EONET ===
async function fetchEONET(endpoint: string) {
  const response = await fetch(`${EONET_BASE}${endpoint}`);
  if (!response.ok) throw new Error(`NASA EONET error: ${response.status}`);
  return response.json();
}

// === FREE ENDPOINT: Overview of active events ===
addEntrypoint({
  key: 'overview',
  description: 'Free overview of current natural events - try before you buy',
  input: z.object({}),
  price: '1',
  handler: async () => {
    const data = await fetchEONET('/events?status=open&limit=10');
    const categories = await fetchEONET('/categories');
    
    const eventSummary = data.events.map((e: any) => ({
      title: e.title,
      category: e.categories[0]?.title || 'Unknown',
      date: e.geometry[0]?.date,
    }));
    
    return {
      output: {
        activeEventsCount: data.events.length,
        recentEvents: eventSummary.slice(0, 5),
        availableCategories: categories.categories.map((c: any) => c.title),
        fetchedAt: new Date().toISOString(),
        dataSource: 'NASA EONET (live)',
      },
    };
  },
});

// === PAID ENDPOINT 1 ($0.001): Active events by category ===
addEntrypoint({
  key: 'events-by-category',
  description: 'Get active natural events by category (wildfires, floods, storms, etc)',
  input: z.object({
    category: z.enum([
      'wildfires', 'floods', 'severeStorms', 'volcanoes', 'earthquakes',
      'drought', 'dustHaze', 'landslides', 'snow', 'seaLakeIce', 'tempExtremes'
    ]).describe('Event category to filter'),
    limit: z.number().optional().default(20).describe('Max events to return'),
  }),
  price: '1000',
  handler: async (ctx) => {
    const categoryMap: Record<string, string> = {
      wildfires: 'wildfires',
      floods: 'floods',
      severeStorms: 'severeStorms',
      volcanoes: 'volcanoes',
      earthquakes: 'earthquakes',
      drought: 'drought',
      dustHaze: 'dustHaze',
      landslides: 'landslides',
      snow: 'snow',
      seaLakeIce: 'seaLakeIce',
      tempExtremes: 'tempExtremes',
    };
    
    const categoryId = categoryMap[ctx.input.category];
    const data = await fetchEONET(`/events?category=${categoryId}&status=open&limit=${ctx.input.limit}`);
    
    const events = data.events.map((e: any) => ({
      id: e.id,
      title: e.title,
      category: e.categories[0]?.title,
      date: e.geometry[0]?.date,
      coordinates: e.geometry[0]?.coordinates,
      sources: e.sources?.map((s: any) => s.url),
    }));
    
    return {
      output: {
        category: ctx.input.category,
        count: events.length,
        events,
        fetchedAt: new Date().toISOString(),
      },
    };
  },
});

// === PAID ENDPOINT 2 ($0.001): Recent events (all categories) ===
addEntrypoint({
  key: 'recent-events',
  description: 'Get the most recent natural events across all categories',
  input: z.object({
    days: z.number().optional().default(7).describe('Number of days to look back'),
    limit: z.number().optional().default(25).describe('Max events to return'),
  }),
  price: '1000',
  handler: async (ctx) => {
    const data = await fetchEONET(`/events?status=open&limit=${ctx.input.limit}&days=${ctx.input.days}`);
    
    const events = data.events.map((e: any) => ({
      id: e.id,
      title: e.title,
      category: e.categories[0]?.title,
      date: e.geometry[0]?.date,
      coordinates: e.geometry[0]?.coordinates,
    }));
    
    // Group by category
    const byCategory: Record<string, number> = {};
    events.forEach((e: any) => {
      byCategory[e.category] = (byCategory[e.category] || 0) + 1;
    });
    
    return {
      output: {
        days: ctx.input.days,
        totalEvents: events.length,
        byCategory,
        events,
        fetchedAt: new Date().toISOString(),
      },
    };
  },
});

// === PAID ENDPOINT 3 ($0.002): Event details ===
addEntrypoint({
  key: 'event-details',
  description: 'Get detailed information about a specific event by ID',
  input: z.object({
    eventId: z.string().describe('NASA EONET event ID'),
  }),
  price: '2000',
  handler: async (ctx) => {
    const data = await fetchEONET(`/events/${ctx.input.eventId}`);
    
    return {
      output: {
        id: data.id,
        title: data.title,
        description: data.description,
        link: data.link,
        closed: data.closed,
        categories: data.categories?.map((c: any) => ({ id: c.id, title: c.title })),
        sources: data.sources?.map((s: any) => ({ id: s.id, url: s.url })),
        geometry: data.geometry?.map((g: any) => ({
          date: g.date,
          type: g.type,
          coordinates: g.coordinates,
          magnitudeValue: g.magnitudeValue,
          magnitudeUnit: g.magnitudeUnit,
        })),
        fetchedAt: new Date().toISOString(),
      },
    };
  },
});

// === PAID ENDPOINT 4 ($0.002): Search events by location ===
addEntrypoint({
  key: 'events-by-region',
  description: 'Search for natural events within a geographic bounding box',
  input: z.object({
    north: z.number().describe('North latitude boundary (-90 to 90)'),
    south: z.number().describe('South latitude boundary (-90 to 90)'),
    east: z.number().describe('East longitude boundary (-180 to 180)'),
    west: z.number().describe('West longitude boundary (-180 to 180)'),
    limit: z.number().optional().default(20),
  }),
  price: '2000',
  handler: async (ctx) => {
    const { north, south, east, west, limit } = ctx.input;
    const data = await fetchEONET(`/events?status=open&limit=${limit}&bbox=${west},${south},${east},${north}`);
    
    const events = data.events.map((e: any) => ({
      id: e.id,
      title: e.title,
      category: e.categories[0]?.title,
      date: e.geometry[0]?.date,
      coordinates: e.geometry[0]?.coordinates,
    }));
    
    return {
      output: {
        boundingBox: { north, south, east, west },
        count: events.length,
        events,
        fetchedAt: new Date().toISOString(),
      },
    };
  },
});

// === PAID ENDPOINT 5 ($0.003): Full natural events report ===
addEntrypoint({
  key: 'full-report',
  description: 'Comprehensive report of current natural events with statistics and breakdown',
  input: z.object({
    days: z.number().optional().default(7).describe('Number of days to analyze'),
  }),
  price: '3000',
  handler: async (ctx) => {
    const [openEvents, categories] = await Promise.all([
      fetchEONET(`/events?status=open&limit=100&days=${ctx.input.days}`),
      fetchEONET('/categories'),
    ]);
    
    // Process events
    const events = openEvents.events.map((e: any) => ({
      id: e.id,
      title: e.title,
      category: e.categories[0]?.title,
      date: e.geometry[0]?.date,
      coordinates: e.geometry[0]?.coordinates,
    }));
    
    // Statistics by category
    const byCategory: Record<string, number> = {};
    events.forEach((e: any) => {
      byCategory[e.category] = (byCategory[e.category] || 0) + 1;
    });
    
    // Find most active category
    const mostActive = Object.entries(byCategory)
      .sort((a, b) => b[1] - a[1])[0];
    
    // Get most recent 10
    const mostRecent = events
      .sort((a: any, b: any) => new Date(b.date).getTime() - new Date(a.date).getTime())
      .slice(0, 10);
    
    return {
      output: {
        summary: {
          totalActiveEvents: events.length,
          periodDays: ctx.input.days,
          mostActiveCategory: mostActive ? { category: mostActive[0], count: mostActive[1] } : null,
          categoriesWithEvents: Object.keys(byCategory).length,
        },
        breakdownByCategory: byCategory,
        availableCategories: categories.categories.map((c: any) => c.title),
        mostRecentEvents: mostRecent,
        generatedAt: new Date().toISOString(),
        dataSource: 'NASA EONET (live)',
      },
    };
  },
});

// === ANALYTICS ENDPOINTS (FREE) ===
addEntrypoint({
  key: 'analytics',
  description: 'Payment analytics summary',
  input: z.object({
    windowMs: z.number().optional().describe('Time window in ms'),
  }),
  price: '1',
  handler: async (ctx) => {
    const tracker = agent.analytics?.paymentTracker;
    if (!tracker) {
      return { output: { error: 'Analytics not available', payments: [] } };
    }
    const summary = await getSummary(tracker, ctx.input.windowMs);
    return {
      output: {
        ...summary,
        outgoingTotal: summary.outgoingTotal.toString(),
        incomingTotal: summary.incomingTotal.toString(),
        netTotal: summary.netTotal.toString(),
      },
    };
  },
});

addEntrypoint({
  key: 'analytics-transactions',
  description: 'Recent payment transactions',
  input: z.object({
    windowMs: z.number().optional(),
    limit: z.number().optional().default(50),
  }),
  price: '1',
  handler: async (ctx) => {
    const tracker = agent.analytics?.paymentTracker;
    if (!tracker) {
      return { output: { transactions: [] } };
    }
    const txs = await getAllTransactions(tracker, ctx.input.windowMs);
    return { output: { transactions: txs.slice(0, ctx.input.limit) } };
  },
});

// === Serve icon ===
app.get('/icon.png', async (c) => {
  try {
    const icon = readFileSync('./icon.png');
    return new Response(icon, { headers: { 'Content-Type': 'image/png' } });
  } catch {
    return c.text('Icon not found', 404);
  }
});

// === ERC-8004 registration file ===
app.get('/.well-known/erc8004.json', (c) => {
  const baseUrl = process.env.RAILWAY_PUBLIC_DOMAIN 
    ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}`
    : 'https://natural-events-intel-production.up.railway.app';
  return c.json({
    type: 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1',
    name: 'natural-events-intel',
    description: 'Real-time natural events from NASA EONET - wildfires, floods, storms, volcanoes. B2A optimized. 1 free + 5 paid endpoints.',
    image: `${baseUrl}/icon.png`,
    services: [
      { name: 'web', endpoint: baseUrl },
      { name: 'A2A', endpoint: `${baseUrl}/.well-known/agent.json`, version: '0.3.0' },
    ],
    x402Support: true,
    active: true,
    registrations: [],
    supportedTrust: ['reputation'],
  });
});

const port = Number(process.env.PORT ?? 3000);
console.log(`Natural Events Intel agent running on port ${port}`);

export default { port, fetch: app.fetch };
