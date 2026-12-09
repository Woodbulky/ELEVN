# ELEVN — Prediction Uncertainty, Explainability & Known Limitations

Implemented across [../../src/services/ml/models.ts](../../src/services/ml/models.ts), [../../src/services/ml/anomaly-detector.ts](../../src/services/ml/anomaly-detector.ts), [../../src/services/intelligence/question-evidence.ts](../../src/services/intelligence/question-evidence.ts), and [../../src/services/intelligence/chat-service.ts](../../src/services/intelligence/chat-service.ts).

---

## 1. Empirical Uncertainty Bounds (No Gaussian Illusion on Tiny Samples)

- Rather than assuming normality ($\hat{y} \pm 1.28\sigma$) on small cricket series, ELEVN builds non-parametric out-of-sample residual intervals when `evaluatedCount >= 8`:
  - Computes empirical quantiles $q_{10}(r)$ and $q_{90}(r)$ from historical walk-forward residuals $r_i = y_i - \hat{y}_i$.
  - Reports $[\text{clamp}(\hat{y} + q_{10}),\; \hat{y} + q_{90}]$ with non-negative physical clamps (`runs >= 0`, `economy >= 0`, `AU >= 0`).
  - Exposes exact `empiricalCoverage80Pct` measured across held-out steps rather than claiming universal probability guarantees.

---

## 2. Transparent Explainability Without Causal Claims

1. **Standardized Ridge Drivers (`featureContributions`):** Lists standardized regression weights sorted by $|\beta_j|$ and labeled strictly as `positive_association`, `negative_association`, or `neutral` (never "sleep caused runs").
2. **Nearest Historical Analogues (`supportingNeighbors`):** Lists up to 3 closest historical rows in train-standardized feature space with date, context label, observed target value, and similarity score $\frac{100}{1 + \text{RMSDist}}$.
3. **Neutral Non-Medical Anomaly Framing:** `detectPersonalAnomalies` describes observations strictly as `higher_than_usual` / `lower_than_usual` relative to historical median/MAD/IQR bounds and appends `'Not a medical or injury-risk assessment.'`.
4. **Groq Q&A Grounding Safeguard:** `retrieveFreshQuestionEvidence` attaches `mlFoundationSummary` bounded strictly to the active athlete, `buildSystemPrompt` instructs the model never to bypass `suppressed` eligibility or claim ML causation, and `validateAndSanitizeGroqReply` strips ungrounded numbers such as fabricated `"99.4% accuracy"` percentages cleanly.

---

## 3. Structural Limitations of V1 Single-Athlete Modeling

- High inherent match-to-match cricket randomness (ball movement, fielding lapses, entry over, opposition bowler skill) caps predictable variance on small personal datasets.
- Missing external wellness telemetry (`recovery_records`, `nutrition_records` currently `0` in `REAL_1`) limits multivariate signal breadth until athlete logging deepens.
- Uniform-feature Euclidean KNN treats all active features equally; when noisy lag features outnumber a single nonlinear relationship (observed in `known_nonlinear_relationship`), KNN performance degrades safely back to `BASELINE_ONLY`.
