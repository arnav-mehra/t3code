// The shell receives pressure before the diff code is necessarily loaded.
let pressured = false;
const idleResources = new Set<() => void>();

export function setDiffMemoryPressure(active: boolean) {
  pressured = active;
  if (active) {
    for (const release of idleResources) release();
    idleResources.clear();
  }
}

export function hasDiffMemoryPressure() {
  return pressured;
}

export function onDiffMemoryPressure(release: () => void) {
  idleResources.add(release);
  return () => {
    idleResources.delete(release);
  };
}
