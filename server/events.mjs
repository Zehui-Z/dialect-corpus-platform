const adminClients = new Set();
const collectorClients = new Map(); // collectorId -> Set<res>

function writeSse(res, eventName, payload) {
  try {
    res.write(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
  } catch {
    // Ignore closed socket writes; close listener cleans up
  }
}

export function registerAdminClient(res, getAdminRegions) {
  const client = { res, getAdminRegions };
  adminClients.add(client);
  writeSse(res, 'connected', { ok: true, ts: Date.now() });

  const heartbeat = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      clearInterval(heartbeat);
    }
  }, 25000);

  return () => {
    clearInterval(heartbeat);
    adminClients.delete(client);
  };
}

export function registerCollectorClient(collectorId, res) {
  let set = collectorClients.get(collectorId);
  if (!set) {
    set = new Set();
    collectorClients.set(collectorId, set);
  }
  set.add(res);
  writeSse(res, 'connected', { ok: true, ts: Date.now() });

  const heartbeat = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      clearInterval(heartbeat);
    }
  }, 25000);

  return () => {
    clearInterval(heartbeat);
    const cur = collectorClients.get(collectorId);
    if (cur) {
      cur.delete(res);
      if (cur.size === 0) collectorClients.delete(collectorId);
    }
  };
}

/**
 * Broadcasts an event to online admins.
 * If region is provided, only admins responsible for that region receive it.
 */
export function broadcastToAdmins(eventName, payload, region = null) {
  for (const client of adminClients) {
    if (region) {
      const regions = client.getAdminRegions();
      if (!regions || !regions.includes(region)) continue;
    }
    writeSse(client.res, eventName, payload);
  }
}

export function broadcastToCollector(collectorId, eventName, payload) {
  const set = collectorClients.get(collectorId);
  if (!set) return;
  for (const res of set) {
    writeSse(res, eventName, payload);
  }
}
