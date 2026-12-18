// One process-local queue. This service assumes a single Node.js process.
let tail = Promise.resolve();

export function withWriteLock(task) {
  const result = tail.then(task, task);
  tail = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}
