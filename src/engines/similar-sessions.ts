import { FactorEvidence } from './evidence';

export interface SimilarSession {
  matchId: string;
  date: string;
  distance: number;
  performanceDeviation: number; // percent deviation
  performanceClassification: 'significantly_above' | 'above' | 'within' | 'below' | 'significantly_below';
}

/**
 * Finds similar historical sessions based on Euclidean distance of factor deviations.
 */
export function findSimilarSessions(
  currentFactors: FactorEvidence[],
  historicalInsights: { matchId: string; date: string; evidenceJson: string }[]
): {
  total: number;
  belowBaseline: number;
  atBaseline: number;
  aboveBaseline: number;
  avgPerformance: number | null;
  similarSessions: SimilarSession[];
} {
  // We'll build a feature vector for the current session based on factor deviation percentages
  const currentVector = currentFactors
    .filter((f): f is FactorEvidence & { deviationPercent: number } => f.dataAvailable && f.deviationPercent != null)
    .map(f => ({ name: f.name, value: f.deviationPercent }));

  if (currentVector.length === 0) {
    return {
      total: 0,
      belowBaseline: 0,
      atBaseline: 0,
      aboveBaseline: 0,
      avgPerformance: null,
      similarSessions: [],
    };
  }

  const similarSessions: SimilarSession[] = [];

  for (const insight of historicalInsights) {
    if (!insight.evidenceJson) continue;

    try {
      const evidence = JSON.parse(insight.evidenceJson);
      if (!evidence.factors || !evidence.deviation) continue;

      const historicalFactors: FactorEvidence[] = evidence.factors;
      
      // Calculate Euclidean distance
      let sumSq = 0;
      let matchedFactors = 0;

      for (const currFeat of currentVector) {
        const histFeat = historicalFactors.find(f => f.name === currFeat.name && f.dataAvailable && f.deviationPercent != null);
        if (histFeat && histFeat.deviationPercent != null) {
          const diff = currFeat.value - histFeat.deviationPercent;
          sumSq += diff * diff;
          matchedFactors++;
        }
      }

      // We only consider sessions where at least half of the factors overlap
      if (matchedFactors > 0 && matchedFactors >= Math.ceil(currentVector.length / 2)) {
        // Normalize distance by number of matched factors
        const distance = Math.sqrt(sumSq / matchedFactors);
        
        similarSessions.push({
          matchId: insight.matchId,
          date: insight.date,
          distance,
          performanceDeviation: evidence.deviation.percentDeviation || evidence.deviation.percent,
          performanceClassification: evidence.deviation.classification,
        });
      }
    } catch {
      // Ignore parse errors for old/invalid insights
    }
  }

  // Sort by distance (closest first)
  similarSessions.sort((a, b) => a.distance - b.distance);
  
  // Take top K nearest neighbors (e.g., top 5)
  const k = 5;
  const topK = similarSessions.slice(0, k);

  let belowBaseline = 0;
  let atBaseline = 0;
  let aboveBaseline = 0;
  let totalPerfDev = 0;

  for (const session of topK) {
    if (session.performanceClassification.includes('below')) {
      belowBaseline++;
    } else if (session.performanceClassification.includes('above')) {
      aboveBaseline++;
    } else {
      atBaseline++;
    }
    totalPerfDev += session.performanceDeviation;
  }

  return {
    total: topK.length,
    belowBaseline,
    atBaseline,
    aboveBaseline,
    avgPerformance: topK.length > 0 ? totalPerfDev / topK.length : null,
    similarSessions: topK,
  };
}
