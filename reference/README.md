# Reference output: n8n-io/n8n

A complete run of the pipeline on the public repository <https://github.com/n8n-io/n8n>, kept as the demo deliverable. Everything under `n8n-io-n8n/` is exactly what the app's **Download all (ZIP)** produces for that project.

| | |
|---|---|
| Imported | 300 most recent pull requests (merged and open) and 1,930 comments, 30 Sep to 5 Oct 2026, anonymous GitHub access (no token) |
| Kept after the noise filter | 757 comments: 95 from people and 662 from AI reviewers (87% AI) |
| Categories | 12 plus Unclear, proposed by the model and locked |
| Models | `gemini-2.5-flash` (classification, checklist wording, report summary), `gemini-2.5-pro` (category discovery, naming groups, skill files), `gemini-embedding-001` (grouping), on Vertex AI |
| Repeated mistakes | 47 groups covering 264 comments |
| Files | 12 skill files, `CHECKLIST.md`, `REPORT.md`, two CSV tables |
| Total LLM spend for the project | about $2.76, including taxonomy experiments and re-runs. A clean run costs roughly $2: discovery $0.7, classification $0.4, grouping $0.16, files $0.5 |

## Read this before relying on it

* **Classification accuracy has not been measured** on this data. The target is at least 80% agreement on 100 hand-labelled comments; use the app's Validation page to measure it. An informal read of about 25 labels looked right for most.
* This repository is almost entirely reviewed by AI bots in the period imported, so the human-reviewer picture is thin (95 comments). Many "repeated mistakes" are the same bot comment posted on several lines.
* The skill files are drafts. Their examples, counts and quotes come straight from the data (anonymized), but the explanatory sentences are written by a model that sees only part of each code hunk. Review before using them.
* The generated text mentions bot account names (for example in the report) but no people.

## Reproduce it

1. `npm install`, add your Vertex AI key in Settings, then `npm run dev` (see the main [README](../README.md)).
2. Add `https://github.com/n8n-io/n8n`, import the 300 newest PRs (date range "All time", max PRs 300).
3. Run Filter, discover and lock the taxonomy, Classify, Cluster, Generate.
4. Download the ZIP from Artifacts, or write the files into a folder with `npx tsx scripts/export-reference.ts <projectId>`.

Results will differ from these files because the model's wording varies and the repository keeps moving. The SQLite database itself (`data/app.db`) is not committed: it holds imported third-party comments and your encrypted secrets.
