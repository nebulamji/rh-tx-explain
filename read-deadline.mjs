// Bound the entire operation, including body reads, and cancel fetches where supported.
export async function readDeadline(ms, read) {
  const controller = new AbortController();
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error('Read timed out');
      error.name = 'TimeoutError';
      reject(error);
      controller.abort(error);
    }, ms);
  });
  try {
    return await Promise.race([deadline, Promise.resolve().then(() => read(controller.signal))]);
  } finally {
    clearTimeout(timer);
  }
}
