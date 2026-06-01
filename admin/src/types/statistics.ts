export interface StatisticsTrendPoint {
  date: string; // 'MM/DD'
  dau: number;
  newUsers: number;
  matches: number;
}

export interface StatisticsScoreBucket {
  rangeStart: number;
  rangeEnd: number;
  count: number;
  tier: string; // 'BRONZE' | 'SILVER' | 'GOLD' | 'PLATINUM'
}

export interface StatisticsHeatmapPoint {
  lat: number;
  lng: number;
  intensity: number; // 0~100
  label: string;
}

export interface StatisticsOverview {
  periodDays: 7 | 30 | 90;
  summary: {
    avgDau: number;
    totalNewUsers: number;
    totalMatches: number;
    matchSuccessRate: number;
  };
  trends: StatisticsTrendPoint[];
  scoreDistribution: { buckets: StatisticsScoreBucket[] };
  regionHeatmap: { points: StatisticsHeatmapPoint[] };
  generatedAt: string;
}
