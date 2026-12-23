## Before (997b9c37)

### /implement

| Phase | Item | Kind | Bytes | Bound | Fallback |
| --- | --- | --- | ---: | --- | ---: |
| Start | /implement body | command body | 44627 | whole | — |
| Context | Decisions | index | 18924 | whole | — |
| Context | Features | index | 12688 | whole | — |
| Context | Rules locate | locator output | 1000 | whole | — |
| Context | Rules range 1 | file read | 5408 | range: Read the `## Rules` range | 32321 |
| Context | Rules range 2 | file read | 4157 | range: Read the `## Rules` range | 26143 |
| Context | Rules range 3 | file read | 9841 | range: Read the `## Rules` range | 55730 |
| 1–12 | Main tool results | locator output | 4000 | whole | — |
| 1–12 | Replies | agent reply | 12000 | whole | — |
| 1–12 | Spawn payloads | prompt | 7000 | whole | — |
| 2–12 | Decisions slices | prompt | 5000 | whole | — |
| 1 | Plan (small) | file read | 24595 | whole | — |
| 1 | Evidence Test Plan (small) | Write payload | 4092 | whole | — |
| 7 | Test Plan paste (small) | prompt | 4092 | whole | — |
| Total | small | — | 157424 | — | — |
| 1 | Render stdout (small) | agent reply | 4146 | whole | — |
| 9 | Git render paste (small) | prompt | 4146 | whole | — |
| Total | small, render counted | — | 165716 | — | — |
| 1 | Plan (large) | file read | 104098 | whole | — |
| 1 | Evidence Test Plan (large) | Write payload | 30561 | whole | — |
| 7 | Test Plan paste (large) | prompt | 30561 | whole | — |
| Total | large, legacy | — | 289865 | — | — |
| 1 | Render stdout (large) | agent reply | 30615 | whole | — |
| 9 | Git render paste (large) | prompt | 30615 | whole | — |
| Total | large, legacy, render counted | — | 351095 | — | — |
| 1 | Plan (large, with Overview) | file read | 88714 | whole | — |
| 1 | Evidence Test Plan (large, with Overview) | Write payload | 10450 | whole | — |
| 7 | Test Plan paste (large, with Overview) | prompt | 10450 | whole | — |
| Total | large, with Overview | — | 234259 | — | — |
| 1 | Render stdout (large, with Overview) | agent reply | 10504 | whole | — |
| 9 | Git render paste (large, with Overview) | prompt | 10504 | whole | — |
| Total | large, with Overview, render counted | — | 255267 | — | — |

### /code-review

| Phase | Item | Kind | Bytes | Bound | Fallback |
| --- | --- | --- | ---: | --- | ---: |
| Start | /code-review body | command body | 31468 | whole | — |
| Context | Decisions | index | 18924 | whole | — |
| Context | Features | index | 12688 | whole | — |
| Context | Rules locate | locator output | 1000 | whole | — |
| Context | Rules range 1 | file read | 5408 | range: Read the `## Rules` range | 32321 |
| Context | Rules range 2 | file read | 4157 | range: Read the `## Rules` range | 26143 |
| Context | Rules range 3 | file read | 9841 | range: Read the `## Rules` range | 55730 |
| 0c | Design with PR guidance | file read | 24595 | whole | — |
| 0e | Prior resolution summary | file read | 4548 | whole | — |
| 0e | Prior resolution copy | Write payload | 4548 | whole | — |
| 1.1 | Changed paths | file read | 856 | whole | — |
| 0–4 | Main tool results | locator output | 2000 | whole | — |
| 0–4 | Other replies | agent reply | 3500 | whole | — |
| 0–4 | Other spawn payloads | prompt | 4000 | whole | — |
| 2 | Focus replies (8) | agent reply | 16000 | whole | — |
| 2 | Focus spawn payloads (8) | prompt | 24000 | whole | — |
| 2 | Decisions slices | prompt | 12000 | whole | — |
| Total | 8 focuses, prompt text only | — | 179533 | — | — |

### /resolve

| Phase | Item | Kind | Bytes | Bound | Fallback |
| --- | --- | --- | ---: | --- | ---: |
| Start | /resolve body | command body | 47033 | whole | — |
| Context | Decisions | index | 18924 | whole | — |
| Context | Features | index | 12688 | whole | — |
| Context | Rules locate | locator output | 1000 | whole | — |
| Context | Rules range 1 | file read | 5408 | range: Read the `## Rules` range | 32321 |
| Context | Rules range 2 | file read | 4157 | range: Read the `## Rules` range | 26143 |
| Context | Rules range 3 | file read | 9841 | range: Read the `## Rules` range | 55730 |
| 0 | PR body | file read | 1262 | whole | — |
| 1a | Lean level reference | reference | 2690 | whole | — |
| 2 | PR body paste | prompt | 1262 | whole | — |
| 2–3 | Known limits paste | prompt | 12 | whole | — |
| 1–10 | Main tool results | locator output | 2250 | whole | — |
| 1–10 | Replies | agent reply | 9000 | whole | — |
| 1–10 | Spawn payloads | prompt | 16000 | whole | — |
| 2–10 | Decisions slices | prompt | 5000 | whole | — |
| 5 | Resolution summary | Write payload | 4548 | whole | — |
| 5–10 | Resolution summary patches | Edit payload | 750 | whole | — |
| 1 | Review reports (lean) | file read | 22781 | whole | — |
| Total | lean, 3 focuses | — | 164606 | — | — |
| 1 | Review reports (median) | file read | 82837 | whole | — |
| Total | median, 10 focuses | — | 224662 | — | — |

### /plan

| Phase | Item | Kind | Bytes | Bound | Fallback |
| --- | --- | --- | ---: | --- | ---: |
| Start | /plan body | command body | 34856 | whole | — |
| Context | Decisions | index | 18924 | whole | — |
| Context | Features | index | 12688 | whole | — |
| Context | Rules locate | locator output | 1000 | whole | — |
| Context | Rules range 1 | file read | 5408 | range: Read the `## Rules` range | 32321 |
| Context | Rules range 2 | file read | 4157 | range: Read the `## Rules` range | 26143 |
| Context | Rules range 3 | file read | 9841 | range: Read the `## Rules` range | 55730 |
| 1–14 | Main tool results | locator output | 3000 | whole | — |
| 1–14 | Replies | agent reply | 40000 | whole | — |
| 1–14 | Spawn payloads | prompt | 35000 | whole | — |
| 5 | Decisions slices | prompt | 4500 | whole | — |
| 4–11 | Pasted replies | prompt | 22000 | whole | — |
| 8–13 | Gate reads | file read | 8000 | whole | — |
| 14 | Temporary artifact (small) | Write payload | 24595 | whole | — |
| 14 | Temporary Test Plan (small) | Write payload | 4092 | whole | — |
| 14 | Final artifact (small) | Write payload | 24595 | whole | — |
| Total | small | — | 252656 | — | — |
| 14 | Temporary artifact (large) | Write payload | 104098 | whole | — |
| 14 | Temporary Test Plan (large) | Write payload | 30561 | whole | — |
| 14 | Final artifact (large) | Write payload | 104098 | whole | — |
| Total | large | — | 438131 | — | — |
