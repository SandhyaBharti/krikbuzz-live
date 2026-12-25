/** Aggregate scored prediction totals in MongoDB and attach safe display names. */
export async function getLeaderboard({ Prediction, User }, matchId = null) {
  const matchStage = matchId === null
    ? { status: 'scored' }
    : { matchId, status: 'scored' };
  const rows = await Prediction.aggregate([
    { $match: matchStage },
    {
      $group: {
        _id: '$userId',
        totalPoints: { $sum: '$points' },
        predictionsScored: { $sum: 1 },
        correctPredictions: { $sum: { $cond: [{ $eq: ['$points', 10] }, 1, 0] } }
      }
    },
    { $sort: { totalPoints: -1, correctPredictions: -1, predictionsScored: -1, _id: 1 } }
  ]);

  if (rows.length === 0) return [];

  const users = await User.find({ _id: { $in: rows.map(row => row._id) } })
    .select('_id name')
    .lean();
  const namesById = new Map(users.map(user => [String(user._id), user.name]));

  let rank = 0;
  let previousPoints;
  return rows.map((row, index) => {
    const totalPoints = Number(row.totalPoints) || 0;
    if (index === 0 || totalPoints !== previousPoints) rank = index + 1;
    previousPoints = totalPoints;

    const userId = String(row._id);
    const correctPredictions = Number(row.correctPredictions) || 0;
    const predictionsScored = Number(row.predictionsScored) || 0;
    const storedName = namesById.get(userId);
    return {
      rank,
      userId,
      displayName: typeof storedName === 'string' && storedName.trim()
        ? storedName.trim()
        : `Fan ${userId.slice(-6)}`,
      totalPoints,
      predictionsScored,
      correctPredictions,
      accuracy: predictionsScored === 0
        ? 0
        : Number(((correctPredictions / predictionsScored) * 100).toFixed(2))
    };
  });
}
