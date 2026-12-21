// POST /api/ops/drill (the detect drill): throws, so the middleware's 500 path writes an "error" event that the local
// operator view (a local tool, outside this repository) must show within 5 minutes. The middleware routes it only with DRILL_ENABLED=1 on a loopback
// host; anywhere else it is a 404 before this runs.
class DrillError extends Error {
  constructor() {
    super("drill");
    this.name = "DrillError";
  }
}
export const onRequestPost: PagesFunction = async () => {
  throw new DrillError();
};
