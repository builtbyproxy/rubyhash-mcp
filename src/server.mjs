#!/usr/bin/env node
/**
 * rubyhash-mcp: MCP server exposing RubyHash (rubyhash.dev) tools to agents.
 * Everything runs locally in this process, nothing is uploaded anywhere,
 * which matches the RubyHash privacy promise.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { diffFromInput, rubyToJson } from "./ruby-hash-tools.mjs";

const server = new McpServer({
  name: "rubyhash",
  version: "0.1.0",
});

server.registerTool(
  "ruby_hash_diff",
  {
    title: "Diff two Ruby hashes",
    description:
      "Compare two Ruby hash literals and return exactly what changed: changed values with before/after, added and removed keys, and explicit type changes (nil to String, Integer to Float, symbol vs string keys). " +
      "Pass either `expected` and `actual` as Ruby hash strings, or pass raw failing Minitest/RSpec output in `raw` and the first two hash literals found will be compared. " +
      "Much cheaper and more reliable than eyeballing large nested hashes in test output.",
    inputSchema: {
      expected: z.string().optional().describe('Expected Ruby hash literal, e.g. {"role"=>"admin"}'),
      actual: z.string().optional().describe('Actual Ruby hash literal, e.g. {"role"=>"editor"}'),
      raw: z
        .string()
        .optional()
        .describe("Raw failing test output containing two hash literals (lines may be prefixed with - and +)"),
    },
  },
  async ({ expected, actual, raw }) => {
    try {
      const result = diffFromInput({ expected, actual, raw });
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    } catch (err) {
      return {
        isError: true,
        content: [{ type: "text", text: `Parse error: ${err.message}` }],
      };
    }
  }
);

server.registerTool(
  "ruby_to_json",
  {
    title: "Convert a Ruby hash to JSON",
    description:
      "Parse a Ruby hash or array literal (hashrockets, symbol keys, shorthand syntax, nesting, nil/true/false) and return clean JSON with alphabetically sorted keys. Symbols are rendered as \":name\" strings.",
    inputSchema: {
      hash: z.string().describe('Ruby hash or array literal, e.g. {name: "x", "role" => :admin}'),
      sort_keys: z.boolean().optional().default(true).describe("Sort hash keys alphabetically (default true)"),
    },
  },
  async ({ hash, sort_keys }) => {
    try {
      const result = rubyToJson(hash, { sortKeys: sort_keys });
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    } catch (err) {
      return {
        isError: true,
        content: [{ type: "text", text: `Parse error: ${err.message}` }],
      };
    }
  }
);

const transport = new StdioServerTransport();
await server.connect(transport);
