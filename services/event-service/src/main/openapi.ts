import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { stringify } from 'yaml';
import { buildOpenApiDocument } from '../adapters/http/openapi-document.js';
import { apiRoutes, EVENT_SERVICE_API_INFO } from '../adapters/http/routes/index.js';
import { platformRoutes } from '../adapters/http/routes/platform.routes.js';

/** Renders the committed OpenAPI file from the Zod route definitions. */
export class OpenApiGenerator {
  static readonly OUTPUT = resolve(
    dirname(fileURLToPath(import.meta.url)),
    '../../../../openapi/event-service.yaml',
  );

  static render(): string {
    const document = buildOpenApiDocument(
      [...platformRoutes, ...apiRoutes],
      EVENT_SERVICE_API_INFO,
    );
    // Shared objects (the RequestId header, ...) are written out in full: no YAML anchors/aliases.
    return stringify(document, { lineWidth: 0, aliasDuplicateObjects: false }).replaceAll(
      '\r\n',
      '\n',
    );
  }

  /** Writes the file, or with `check` reports whether it is current. Returns the exit code. */
  static run(check: boolean): number {
    const rendered = OpenApiGenerator.render();
    if (check) {
      const current = existsSync(OpenApiGenerator.OUTPUT)
        ? readFileSync(OpenApiGenerator.OUTPUT, 'utf8')
        : undefined;
      if (current !== rendered) {
        console.error('openapi/event-service.yaml is out of date: run npm run openapi');
        return 1;
      }
      return 0;
    }
    mkdirSync(dirname(OpenApiGenerator.OUTPUT), { recursive: true });
    writeFileSync(OpenApiGenerator.OUTPUT, rendered, 'utf8');
    return 0;
  }
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  process.exit(OpenApiGenerator.run(process.argv.includes('--check')));
}
