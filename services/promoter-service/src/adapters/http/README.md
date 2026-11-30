# adapters/http/

Already here: `app.ts` (`createApp`), `request-id.ts`, `problem.ts` (problem+json errors, `HttpProblem`).

To add: feature routers (mount them through `registerRoutes` in `createApp`) and an auth middleware that trusts `X-User-Id` (set by the Gateway) and `X-Service-Name` (set by calling services); see design doc section 7 notes. Whoever implements the first protected route adds it.
