async function request(path, body, method = 'POST', signal) {
  const response = await fetch('/api' + path, body === undefined ? { signal } : {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    const detail = Array.isArray(data.detail) ? data.detail.map(entry => entry.msg).join(' ') : data.detail;
    throw new Error(detail || `Request failed (${response.status})`);
  }
  return response;
}

export async function read(path, body, signal) {
  return (await request(path, body, 'POST', signal)).json();
}

export async function update(path, body) {
  return (await request(path, body, 'PUT')).json();
}

export async function remove(path) {
  const response = await fetch('/api' + path, { method: 'DELETE' });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.detail || `Delete failed (${response.status})`);
  }
  return response.json().catch(() => ({ deleted: true }));
}

export async function buildRack(body, onEvent) {
  const response = await request('/designs/build', body);
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  let complete = false;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        if (!line.trim()) continue;
        const event = JSON.parse(line);
        complete ||= event.type === 'complete';
        onEvent(event);
      }
    }
    if (!complete) throw new Error('The assembly stream ended early. The last installed equipment is still visible.');
  } finally {
    reader.releaseLock();
  }
}
