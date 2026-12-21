# Import a CSV and run a formula

A user loads a lead table from CSV on the empty home screen, adds an output column, programs it in the Formula Editor, saves, and executes the formula so results appear in the grid.

## Sub-features

- `csv-upload` loads headers and rows from a local CSV into the grid.
- `add-column` creates an empty output column.
- `open-editor` opens `Edit Formula: <column>` for programming.
- `execute-column` runs `Execute Formula` on all rows.
- `read-cell` opens `Cell Details` to show the untruncated cell value and run a single cell.

## How to get to it (user POV)

- Open `http://localhost:8080/app` (`/` is the marketing landing page) with an empty grid, then upload a CSV via the `Drop your CSV` dropzone (`Browse files`).
- On the populated grid, click `Add column` in the table toolbar and submit `Add Column`; the new column's formula editor auto-opens.
- If needed, hover the column header and click its gear, or open a cell's `Cell Details` and choose `Edit Formula` / `Run Formula`.
- Hover the column header and click ▶, then click `Execute` in the `Execute Formula` dialog.

## Driving it with agent-browser

Preconditions:

- Doctor passes and the `verify-bricks` browser session is fresh (empty home with `Drop your CSV`).
- `$Evidence\sample.csv` exists with headers `FirstName,Role,Company,Notes` and one lead row.
- No prior table exists in this session.

- **Upload fixture.** Run `agent-browser --session verify-bricks open http://localhost:8080/app`, then `agent-browser --session verify-bricks upload 'input[type=file]' "$Evidence\sample.csv"` and `agent-browser --session verify-bricks wait --text "YOUR GRID"` (rendered heading is uppercase; `"Your grid"` times out). The grid shows `4 columns`, `1 rows`, and headers `FirstName`, `Role`, `Company`, `Notes`.
- **Add output column.** Click `Add column`; in `Add New Column` fill placeholder `Enter column name...` with `Outreach` and click `Add Column`. A header `Outreach` appears, the footer shows `5 columns`, and the new column's formula editor auto-opens.
- **Open editor.** If the editor is not already open, run `agent-browser --session verify-bricks find text "Outreach" hover`, then click the header's gear button real ref (second button in that `th`; quote refs as `'@eN'` and avoid the `eval --stdin` DOM-click fallback). Sheet `Edit Formula: Outreach` opens with mode tabs.
- **Save and run.** Choose a mode, fill its inputs, click `Save Formula`; the sheet closes, toast `Formula Saved` appears, and the header gains `f(x)`. Hover the header, click ▶, leave `All Rows` selected, click `Execute`, and wait for toast `Formula Executed` and for `running…` to clear.
- **Read full cell.** Click the `Outreach` cell; `Cell Details` shows `Content`, `Length`, and `Type`. Capture a screenshot of the sheet and the full content text.

## Gotchas

- CSV upload on an existing table auto-saves/replaces data; start from an empty throwaway session instead of clearing real data.
- The header gear, ▶, and trash buttons are icon-only and hidden at rest; snapshot refs need hovering first. Click the real element ref (`'@eN'`) rather than a DOM `eval --stdin` click fallback.
- `Cell Details` only shows `Edit Formula` after a formula exists; for a new column use the header gear.
- Long generated messages are truncated in the grid cell; proof must come from `Cell Details` (or an export), not the 200px cell text.
- Running a column opens the `Execute Formula` dialog first; `Execute` is the confirming action, not the ▶ click alone.
