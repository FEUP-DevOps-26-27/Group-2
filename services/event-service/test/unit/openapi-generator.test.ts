import { describe, expect, it } from 'vitest';
import { OpenApiGenerator } from '../../src/main/openapi.js';

describe('OpenApiGenerator', () => {
  it('renders an OpenAPI 3.1 YAML document with LF line endings and one trailing newline', () => {
    const text = OpenApiGenerator.render();

    expect(text.startsWith('openapi: 3.1.0')).toBe(true);
    expect(text).toContain('/health/live:');
    expect(text).not.toContain('\r');
    expect(text.endsWith('\n')).toBe(true);
    expect(text.endsWith('\n\n')).toBe(false);
  });

  it('writes shared objects in full, without YAML anchors or aliases', () => {
    const text = OpenApiGenerator.render();

    expect(text).toContain('$ref: "#/components/headers/RequestId"');
    expect(text).not.toMatch(/: [&*]a\d+/);
    expect(text).not.toMatch(/- [&*]a\d+/);
  });

  it('is deterministic', () => {
    expect(OpenApiGenerator.render()).toBe(OpenApiGenerator.render());
  });

  it('points OUTPUT at openapi/event-service.yaml in the repo root', () => {
    expect(OpenApiGenerator.OUTPUT.replaceAll('\\', '/')).toMatch(
      /\/openapi\/event-service\.yaml$/,
    );
  });
});
