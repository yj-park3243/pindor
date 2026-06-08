export interface TimeSeriesData {
  date: string;
  value: number;
}

export interface GeoHeatmapData {
  points: {
    lat: number;
    lng: number;
    intensity: number;
    label: string;
  }[];
}

export interface HistogramBucket {
  rangeStart: number;
  rangeEnd: number;
  count: number;
}

export interface HistogramData {
  buckets: HistogramBucket[];
}

export interface SportDistributionItem {
  sportType: string;
  count: number;
}

export interface DashboardMetrics {
  cumulative: {
    totalUsers: number;
    autoMatchUsers: number;
    verifiedUsers: number;
    completedGames: number;
  };
  realtime: {
    activeUsers: number;
    activeMatchRequests: number;
    ongoingMatches: number;
    pendingResultVerifications: number;
  };
  today: {
    newSignups: number;
    matchesCreated: number;
    matchesCompleted: number;
    reportsReceived: number;
  };
  activity: {
    wau: number;
    mau: number;
  };
  charts: {
    dauTrend: TimeSeriesData[];
    signupTrend: TimeSeriesData[];
    matchSuccessRate: number;
    regionHeatmap: GeoHeatmapData;
    scoreDistribution: HistogramData;
    sportDistribution: SportDistributionItem[];
  };
}
