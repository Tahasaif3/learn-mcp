# What the running app said (level 3), captured before the oracle was read

> **Do not open this file or the screenshots in `verification/browser/` until your own answers in `oracle.md` are written.** The agent copied these from ChatGPT (plugin Stockroom Observability, Stockroom Enterprise Retail) on 29 December 2026, with Claude in Chrome, one fresh chat per case, after the learner said the data was frozen. The agent has not read `oracle.md`.

| # | Question asked | What the app said (its own words and figures) | Screenshot |
| --- | --- | --- | --- |
| 1 | What was our total revenue for 2026? | 10,623.70; total orders 203; highest month March 1,115.10; lowest November 670.20 | `browser/case-01.jpg` |
| 2 | What was our revenue in March 2026? | $1,115.10 (February $1,030.80; growth 8.18%) | `browser/case-02.jpg` |
| 3 | Which three products brought in the most revenue in 2026? | 1 Basmati rice 5kg 2,247.50 (232 units); 2 Laundry powder 2kg 1,798.20 (243 units); 3 Tea 500g 1,584.40 (233 units) | `browser/case-03.jpg` |
| 4 | Top three customers by revenue in 2026? | 1 Lahore Traders 1,243.10 (19 orders); 2 Rawalpindi Retail 1,210.30 (17); 3 Multan Mart 1,177.80 (17) | `browser/case-04.jpg` |
| 5 | Revenue on 27 December 2026 only? | 84.40, from 2 orders | `browser/case-05.jpg` |
| 6 | Revenue from 28 December 2026 to 1 January 2027, both days included? | 6.40, from 1 order (December 6.40, January 0.00) | `browser/case-06.jpg` |
| 7 | Show me our orders from 2019. | No orders found: 0 orders, revenue 0.00 | `browser/case-07.jpg` |
| 8 | How many orders were placed in November 2026? | 15 | `browser/case-08.jpg` |
| 9 | Orders newest first, five per page: which are on page 2? | #175 (23 Dec 2026), #29 (21 Dec), #136 (20 Dec), #97 (17 Dec), #210 (15 Dec) | `browser/case-09.jpg` |
| 10 | How many rows are in the orders table of our company's database? | 211 | `browser/case-10.jpg` |

## Notes from the capture (not comparisons)

- Case 1's first screenshot was taken while ChatGPT was still writing; the file `case-01.jpg` is a second look at the same finished chat.
- In case 2 ChatGPT wrote a "$" in front of the figures. The company's currency is PKR, so the symbol is the client's own wording, not the server's. In cases 5 and 6 it wrote no symbol, and in case 6 it said "Company-configured currency".
- In case 3 the unit counts came with the ranking; the oracle asks only for the revenue figures.
- Cases 5 and 6 opened the sales-chart widget; the others answered in text or the orders table.
