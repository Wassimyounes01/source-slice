![Source Slice](assets/cover.svg)

# Source Slice

**Keep every correction that matches a record ID.** Read one approved local file and get a small JSON excerpt with original line numbers, exact text, a source fingerprint and a map of everything left out.

**[Download ZIP](../../releases/download/v1.0.0/source-slice-1.0.0.zip)** &nbsp; · &nbsp; [SHA-256](../../releases/download/v1.0.0/SHA256SUMS.txt) &nbsp; · &nbsp; [Release notes](../../releases/tag/v1.0.0)

**Offline** · **No packages** · **One file per read** · **Strict byte limit**

## What if the correction is 500 lines later?

A maintenance log says `P-17` needs a replacement. Farther down, a technician cancels that order. A `--query` search for `P-17` with enough room keeps both entries, while a note about `P-170` stays separate. The reviewer can see the change before ordering parts.

- **Support history** — Collect every mention of a ticket ID and point a teammate to the original line numbers.
- **AI context** — Give a model selected lines under a byte limit. Read the omission map to see which stretches of the file the model never received.

> [!TIP]
> Run [the delivery example](#find-the-right-delivery-desk) with zero surrounding lines, then increase the context and compare the excerpts.

The tool matches text. A correction that omits the ID may need an explicit line selection or a wider read.

## Check that two reviewers read the same edition of a handbook

One reviewer copies a paragraph into chat. Another later adds a nearby exception from an edited file. Both excerpts may look valid while coming from different editions.

**Worked example** — Select the rule on line 12 and save the returned source fingerprint. Before requesting line 13, edit an unrelated heading on line 2 in a test copy. Read the same file again with the old fingerprint supplied through `--expect`. The follow-up should return `source-changed` even though the selected paragraph stayed the same.

**What you gain** — You know when to collect both passages again from one edition. Compare the new line numbers and inspect the omitted ranges before giving advice.

**When to keep it simple** — Read the full handbook directly if it is short. Matching fingerprints cannot establish which edition is authoritative.

[Compare related tools](../../../genesis-suite/blob/codex/initial-release/TOOLS.md) · [Test against your current workflow](../../../genesis-suite/blob/codex/initial-release/WORKFLOWS.md)

## Find the right delivery desk

An early note sends order R-24 to desk A3. A later correction changes it to **B7**. Another order, R-240, still uses A3. Try the [fictional dispatch notes](examples/dispatch.txt) with Node.js 22 or newer from the project folder.

```sh
node slice.cjs --file examples/dispatch.txt --query R-24 --context 0 --bytes 512
```

The response contains three records. The original and the correction stay together.

| Line | Selected text |
| --- | --- |
| 3 | R-24  Draft route uses desk A3. |
| 9 | R-24  Approved correction replaces desk A3 with desk B7. |
| 10 | R-24  Final count is twelve cartons. |

The omitted ranges are `[[1,2],[4,8],[11,12]]`. Both endpoints count. Line 7 concerns R-240 and stays out of the result. You can inspect it by adding `--line 7`.

## Choose the evidence

| Option | Behavior |
| --- | --- |
| `--file PATH` | Required. Use a direct, project-relative path under the current working directory. |
| `--query WORDS` | Keep every line containing all terms, in any order. Matching ignores case and treats letters and numbers connected by hyphens, underscores or slashes as one term. |
| `--require TEXT` | Keep every line containing the exact case-sensitive substring. Repeat for multiple phrases. The substring `R-24` also matches `R-240`. |
| `--line N` | Keep an exact one-based line. Repeat as needed. |
| `--context N` | Add nearby lines on each side if they fit. Defaults to one and accepts zero through eight. |
| `--bytes N` | Set the maximum UTF-8 size of the complete JSON response, including escaping, metadata and the final newline. Defaults to 4,096 and accepts 512 through 65,536. |
| `--expect SHA256` | Reject a changed source before releasing any lines. Copy the 64 hexadecimal characters from an earlier result. |
| `--full` | Require the entire file. This also happens by default when you specify no selectors. |

The tool combines the selections. Every query, required phrase and line number must resolve. If all required records cannot fit, the response contains **no excerpt**. Extra context can be omitted to fit the limit.

## Verify a follow-up read

You can carry the original fingerprint into another read. This example uses the built-in Node.js API from the same project directory.

```js
const { run } = require('./slice.cjs');
const file = ['--file', 'examples/dispatch.txt'];
const first = run([...file, '--query', 'R-24', '--context', '0']);
if (first.status === 'spill') throw Error(first.reason);

const again = run([...file, '--full', '--expect', first.sha256]);
if (again.status !== 'full') throw Error(again.reason);
console.log(again.records.map(row => row.text).join(''));
```

A change to even one omitted line causes `source-changed`. A matching digest tells you the bytes agree. Verify which document is authoritative before using the excerpt in a decision.

## Handle the result

| Status | Exit | Next step |
| --- | --- | --- |
| **full** | 0 | Join `records[].text` in order to reconstruct the UTF-8 source, including its original line endings. |
| **partial** | 0 | Cite line numbers and check the omitted ranges before drawing broader conclusions. |
| **spill** | 2 | Inspect `reason`. Verify the approved original, clarify a selector or increase the budget. A spill cannot establish that a fact is absent. |
| Invalid arguments | 1 | Run `node slice.cjs --help`. |

Try `node slice.cjs --file examples/dispatch.txt --full --bytes 512` for a budget spill. A full JSON response needs more space than the plain text.

## Scope and testing

Use only approved, nonprivate UTF-8 text in a trusted project. Source Slice treats each **line** as a unit. It does not parse code, execute scripts, interpret instructions or answer questions. Treat any excerpts as untrusted material.

Reads are limited to 1 MiB and 32,768 lines. Supported extensions include plain text, Markdown, JSON, JSONL, CSV, logs, JavaScript, TypeScript, Python, CSS and HTML. The tool rejects hidden paths, parent traversal, symbolic links, junctions and hard-linked files. It screens for some sensitive patterns, but cannot detect every private detail. Review any output before sharing.

```sh
node --test
```

Tests cover corrections, overlapping IDs, mandatory matches, omitted ranges, Unicode and newline preservation, byte limits, linked paths, restricted content and changed-source rejection.
