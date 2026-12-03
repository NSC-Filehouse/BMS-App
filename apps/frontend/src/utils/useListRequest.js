import React from 'react';

// Pagination, filters and typed searches share one active request per list.
export function useListRequest() {
  const active = React.useRef(null);
  const timer = React.useRef(null);
  const cancel = React.useCallback(() => {
    clearTimeout(timer.current);
    active.current?.abort();
  }, []);
  React.useEffect(() => cancel, [cancel]);

  const begin = React.useCallback(() => {
    cancel();
    active.current = new AbortController();
    return active.current.signal;
  }, [cancel]);

  const schedule = React.useCallback((callback, delay = 300) => {
    cancel();
    timer.current = setTimeout(callback, delay);
  }, [cancel]);

  return { begin, schedule, cancel };
}
