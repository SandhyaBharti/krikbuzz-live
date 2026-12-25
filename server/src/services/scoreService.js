export async function getScore({Ball,Match},matchId){
  const match=await Match.findOne({matchId}).lean();
  if(!match) return null;
  const innings=match.innings||1;
  const balls=await Ball.find({matchId,innings}).sort({seq:1}).lean();
  const runs=balls.reduce((n,b)=>n+Number(b.totalRuns||0),0);
  const wickets=balls.reduce((n,b)=>n+(b.wicket?1:0),0);
  const legalBalls=balls.reduce((n,b)=>n+(b.legal?1:0),0);
  const rate=legalBalls?runs/(legalBalls/6):0;
  return {innings,runs,wickets,legalBalls,overs:`${Math.floor(legalBalls/6)}.${legalBalls%6}`,runRate:rate.toFixed(2)};
}
