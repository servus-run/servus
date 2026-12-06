import { describe, expect, it } from "vitest";
import type { BlueprintInputField } from "../../src/shared/templates.js";
import { databaseKindLabel, databaseRestoreExtension } from "../../src/web/DatabaseRestore.js";
import { buildDefaultInputs, buildTemplateInputsPayload } from "../../src/web/TemplateProjects.js";

describe("Database restore helpers (P0 point 2)", () => {
  it("maps every managed database kind to its exact export extension and label", () => {
    expect(databaseRestoreExtension("postgres")).toBe(".dump");
    expect(databaseRestoreExtension("redis")).toBe(".rdb");
    expect(databaseRestoreExtension("mongodb")).toBe(".archive");
    expect(databaseRestoreExtension("mysql")).toBe(".sql");
    expect(databaseRestoreExtension("mariadb")).toBe(".sql");

    expect(databaseKindLabel("postgres")).toBe("PostgreSQL");
    expect(databaseKindLabel("redis")).toBe("Redis 7");
    expect(databaseKindLabel("mongodb")).toBe("MongoDB");
    expect(databaseKindLabel("mysql")).toBe("MySQL");
    expect(databaseKindLabel("mariadb")).toBe("MariaDB");
  });
});

describe("Template inputs payload builder (P0 point 3)", () => {
  it("includes pre-selected required select options and required defaults even when untouched", () => {
    const fields: BlueprintInputField[] = [
      {
        key: "edition",
        label: "Edition",
        type: "select",
        required: true,
        options: [
          { value: "ce", label: "Community" },
          { value: "ee", label: "Enterprise" },
        ],
      },
      {
        key: "adminEmail",
        label: "Admin email",
        type: "email",
        required: true,
        default: "admin@example.com",
      },
      {
        key: "optionalNote",
        label: "Optional note",
        type: "text",
      },
      {
        key: "enableMetrics",
        label: "Enable metrics",
        type: "boolean",
        default: false,
      },
    ];

    const defaults = buildDefaultInputs({
      id: "fixture",
      name: "Fixture",
      description: "Fixture",
      version: "1.0.0",
      publisher: "Test",
      setup: "Open",
      images: ["nginx:1.27-alpine"],
      inputs: fields,
    });

    expect(defaults).toEqual({
      edition: "ce",
      adminEmail: "admin@example.com",
      optionalNote: "",
      enableMetrics: false,
    });

    const payload = buildTemplateInputsPayload(fields, defaults, new Set());
    expect(payload).toEqual({
      edition: "ce",
      adminEmail: "admin@example.com",
    });

    const touchedPayload = buildTemplateInputsPayload(
      fields,
      { ...defaults, optionalNote: "staging", enableMetrics: true },
      new Set(["optionalNote", "enableMetrics"]),
    );
    expect(touchedPayload).toEqual({
      edition: "ce",
      adminEmail: "admin@example.com",
      optionalNote: "staging",
      enableMetrics: true,
    });
  });
});
