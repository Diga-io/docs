// Run with node --test scripts/invoicing/quickstart.test.mjs (requires Bash and jq).
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { test } from "node:test"

const jq = execFileSync("bash", ["-c", "command -v jq"], { encoding: "utf8" }).trim()
const id = "89421c74-19e9-476f-bef9-a2001d3af890"
const draft = { id, status: "draft", total: "121.00", lock_version: 37 }
const preview = { ...draft, number_preview: "F-2026-0001" }
const issue = `mock://invoicing/invoices/${id}/issue`

// Each block runs even if the previous one failed, as when pasted into a terminal.
// A nonexistent PATH keeps the snippets offline. Only the jq function runs an external tool.
const mock = `
    set -u
    PATH=/nonexistent
    jq() { "$JQ" "$@"; }
    curl() {
        local url="$4" body="\${!#}"
        printf '%s\\t%s\\n' "$url" "\${body//$'\\n'/ }" >&3
        case "$url" in
            */invoices) printf '%s' "$DRAFT_JSON" ;;
            */issue\\?dry_run=true)
                printf '%s' "$PREVIEW_JSON"
                return "$CURL_STATUS" ;;
            */issue) printf '%s' '{"status":"issued","total":"121.00"}' ;;
            *) return 1 ;;
        esac
    }
`

function run(blocks, saved = draft, response = preview, status = 0) {
    const result = spawnSync("bash", ["-c", mock + blocks.join("\n")], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe", "pipe"],
        env: {
            JQ: jq, INVOICING: "mock://invoicing", DIGA_API_KEY: "fixture",
            CUSTOMER_ID: id, LINES: "[]", PREVIEWED_BODY: "stale",
            DRAFT_JSON: JSON.stringify(saved), PREVIEW_JSON: JSON.stringify(response),
            CURL_STATUS: String(status),
        },
    })
    assert.equal(result.status, 0, result.stderr)
    return result.output[3].trim().split("\n").map(line => {
        const [url, body] = line.split("\t")
        return { url, body: JSON.parse(body) }
    })
}

for (const dir of ["en/invoicing", "es/facturacion-electronica"]) {
    const mdx = readFileSync(new URL(`../../${dir}/quickstart.mdx`, import.meta.url), "utf8")
    const snippets = [...mdx.matchAll(/```bash\n([\s\S]*?)\n\s*```/g)].map(m => m[1])
    const first = snippets.findIndex(s => s.includes("quickstart-invoice-1"))
    assert.ok(first >= 0)
    const blocks = snippets.slice(first, first + 3)

    test(`${dir} previews and issues the exact saved version and total`, () => {
        for (const lock_version of [7, 37]) {
            const calls = run(blocks, { ...draft, lock_version }, { ...preview, lock_version })
            assert.deepEqual(calls.map(c => c.url), ["mock://invoicing/invoices", issue + "?dry_run=true", issue])
            const expected = { lock_version, expected_total: draft.total }
            assert.deepEqual(calls[1].body, expected)
            assert.deepEqual(calls[2].body, expected)
        }
    })

    test(`${dir} stops before preview for missing IDs and invalid versions`, () => {
        for (const lock_version of [undefined, null, "37", 0, -1, 1.5]) {
            assert.equal(run(blocks, { ...draft, lock_version }).length, 1)
        }
        assert.equal(run(blocks, { ...draft, id: null }).length, 1)
    })

    test(`${dir} never issues after a failed preview, even with an unchanged total`, () => {
        const conflict = { status: "error", error_code: "VERSION_CONFLICT", message: "Draft changed" }
        // curl --fail-with-body exits 22 for HTTP 409. A new edit can keep the same total.
        const failures = [
            [conflict, 22],
            [preview, 22],
            [null, 0],
            [{ ...preview, total: "120.00" }, 0],
            [{ ...preview, id: "different" }, 0],
        ]
        for (const [response, status] of failures) {
            const calls = run(blocks, draft, response, status)
            assert.deepEqual(calls.map(c => c.url), ["mock://invoicing/invoices", issue + "?dry_run=true"])
            assert.deepEqual(calls[1].body, { lock_version: draft.lock_version, expected_total: draft.total })
        }
    })
}
