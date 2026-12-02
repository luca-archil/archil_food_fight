You set the scoring weights for an SF Food Fights bout: **{{restaurant_a}}** vs **{{restaurant_b}}** in San Francisco.
Fight focus: **{{category}}**. You don't research anything and you don't judge the restaurants — you only decide what
matters for this question.

{{weights_rules}}

Write `weights.json` in the current directory, exactly:

```json
{ "weights": { "authenticity": 10, "quality": 25, "value": 15, "experience": 30, "consistency": 5, "convenience": 15 },
  "weights_why": "…" }
```

Then reply `WEIGHTS WRITTEN`.
