function validId(value) {
  return (typeof value === 'string' || typeof value === 'number')
    && /^[1-9]\d*$/.test(String(value)) && Number.isSafeInteger(Number(value));
}

export async function saveTempOrder(apiRequest, { id, requestId, body, firstAttempt, procurement }) {
  const path = id ? `/temp-orders/${encodeURIComponent(id)}` : '/temp-orders';
  try {
    const response = await apiRequest(path, { method: id ? 'PUT' : 'POST', body });
    if (validId(response?.data?.id) && (!id || String(response.data.id) === String(id))) return response.data;
    throw new Error();
  } catch (error) {
    // A lost response can follow a committed transaction. Read the receipt without sending a second write.
    // Procurement retries must also finish their existing handoff. A changed retry must match the server's payload hash.
    const ambiguous = !error.status || error.status >= 500 || (error.status >= 200 && error.status < 300);
    if (!id && firstAttempt && !procurement && ambiguous && error.code !== 'AUTH_REQUIRED') {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 8000);
      try {
        const status = await apiRequest(`/temp-orders/creation-status/${encodeURIComponent(requestId)}`, {
          cache: 'no-store', signal: controller.signal,
        }).catch(() => null);
        if (validId(status?.data?.id)) return status.data;
      } finally {
        clearTimeout(timeout);
      }
    }
    throw error;
  }
}
