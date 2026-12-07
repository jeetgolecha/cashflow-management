# Forecast algorithm experiments

This document records algorithm comparisons requested before any production change. It describes the test method and findings,
not private model deliberations. No application code or forecast behavior was changed for these experiments.

## 2026-12-07: exponential smoothing and damped trend comparison

### Data and scope

- Imported one client's Quanto sales and stock reports into a throwaway SQLite database outside the repository, using the normal
  importer. The temporary extraction, database, and experiment script were removed after analysis.
- The sales history contains **718,447 lines**, from **2025-05-23 through 2026-11-22**, with 16 stock snapshots. A few malformed
  stock rows were rejected by the importer; all files completed successfully.
- This is the **same underlying client history already summarized in `Evidence.md`**: the date span and row count match. It is a
  reproducibility check, not independent validation on a new client.

### Test design

At each month-end cutoff from **2026-01-31 through 2026-10-31**, each forecast used only sales dated on or before that cutoff.
The target was taxable sales over the following 30 days. The final cutoff has only 22 observed days because the uploaded history
ends on 2026-11-22; it is reported in the full-history score but excluded from the complete-window holdout.

The first six complete cutoffs (January–June 2026) formed the development period. The final three complete cutoffs
(July–September 2026) were held out from parameter selection. Results use weighted absolute percentage error (WAPE):

`WAPE = sum(abs(forecast - actual)) / sum(actual)`

Bias is `sum(forecast - actual) / sum(actual)`; negative values mean underforecasting. Lower WAPE is better.

### Compared methods

1. **Current seasonal model:** the production event-aware model, including its default starting estimates.
2. **Trailing 90-day average:** mean daily taxable sales in the 90 days before the cutoff, extended over the forecast horizon.
3. **Simple exponential smoothing (SES):** additive level-only smoothing of complete Monday–Sunday sales totals.
4. **Damped Holt trend:** level and trend smoothing of those weekly totals, with trend damped at longer horizons.

For SES and damped Holt, smoothing parameters were selected independently at each cutoff by minimizing one-week-ahead error over
up to the preceding eight weekly origins, then refit through the latest complete week. The parameter grids were fixed in advance:
SES alpha `{0.1, 0.2, 0.3, 0.5, 0.7, 0.9}`; Holt alpha `{0.1, 0.2, 0.3, 0.5, 0.7}`, beta `{0.05, 0.1, 0.2, 0.3}`,
and damping phi `{0.8, 0.9, 0.95, 1.0}`. Weekly forecast totals were allocated evenly across their days to obtain the 30-day
revenue forecast. These are transparent statistical benchmarks; they do not include the current model's event calendar.

### Results

| Method | Development WAPE (Jan–Jun) | Holdout WAPE (Jul–Sep) | All available windows* |
|---|---:|---:|---:|
| Current seasonal model | **17.3%** | 27.8% | **21.6%** |
| Trailing 90-day average | 18.5% | **27.3%** | 29.7% |
| Simple exponential smoothing | 29.2% | 37.2% | 31.0% |
| Damped Holt trend | 34.2% | 47.7% | 34.2% |

*The all-window score contains nine 30-day targets and the final 22-day target. The holdout comparison contains three complete
30-day targets only.

The seasonal model beat the trailing average in development, but did **not** improve the holdout score: the trailing average was
ahead by 0.5 percentage points. SES and damped trend were substantially worse on both periods. Three holdout windows are too few
to establish a reliable difference, particularly when one festival period can dominate aggregate revenue.

### Interpretation and next steps

- This comparison does not justify replacing the event-aware seasonal model with SES or damped Holt. They omit event effects and
  did not help on this client's held-out months.
- An earlier exploratory test tried several fixed blends of the seasonal and trailing-average forecasts on all available windows.
  The best blend appeared about 0.6 points better than the seasonal model, but the same windows were used to inspect and choose
  the blend weight. That is data snooping; its apparent gain is **not** a holdout result and must not be used to change production.
- A future comparison worth running is an event-aware regression with day-of-week effects and a damped underlying level, or a
  forecast combination whose weight is chosen using only earlier rolling-origin errors. Both must be evaluated on untouched later
  periods and on another client before they can drive forecasts. Forecast combinations can be competitive across broad benchmark
  collections, but that does not guarantee improvement for this shop ([M4 competition paper](https://doi.org/10.1016/j.ijforecast.2019.04.014)).
- The current dataset is about 18 months long and matches the client history already used in the product's evidence. A later period
  or another consented, anonymized client is needed for a genuinely independent check.

No algorithm was promoted and no production files were modified. The results support retaining the current forecast while gathering
more independent validation data.
