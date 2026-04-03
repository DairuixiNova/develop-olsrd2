# Unified Web Shell

## Phase 4 Integration Runbook

Run the complete integration stack from this folder:

```bash
npm install
npm run dev:phase4
```

The script starts three services:

1. `datavision-project-clean/server` on `8080`
2. `narrow-band webview` in integrated mode on `8081`
3. `unified-web` (Vite) on `5174`

Expected health checks:

- Broadband: `http://127.0.0.1:8080/api/health`
- Narrowband: `http://127.0.0.1:8081/health`
- Unified frontend: `http://127.0.0.1:5174/`

Use `Ctrl+C` in the terminal to stop all services together.
