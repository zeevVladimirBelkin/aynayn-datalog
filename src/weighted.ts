export interface Evidence {
  readonly id: string;
  readonly feature: string;
  readonly weight: number;
  readonly value: number;
  readonly reliability?: number;
  readonly provenance?: readonly string[];
  readonly correlationGroup?: string;
  readonly correlation?: number;
}

export interface CorrelationSample {
  readonly sampleId: string;
  readonly signals: Readonly<Record<string, number | null | undefined>>;
}
export interface PairwiseCorrelationEstimate {
  readonly signalA: string;
  readonly signalB: string;
  readonly samples: number;
  readonly rawCorrelation: number;
  readonly correlation: number;
}
export interface CorrelationGroupEstimate {
  readonly id: string;
  readonly signals: readonly string[];
  readonly correlation: number;
  readonly pairs: readonly PairwiseCorrelationEstimate[];
}
export interface CorrelationEstimationOptions {
  readonly minSamples?: number;
  readonly shrinkage?: number;
  readonly minCorrelation?: number;
}
export function estimatePairwiseCorrelations(
  samples: readonly CorrelationSample[],
  options: Pick<CorrelationEstimationOptions,"minSamples"|"shrinkage"> = {}
): PairwiseCorrelationEstimate[] {
  const minSamples=options.minSamples??4,shrinkage=options.shrinkage??4;
  if(!Number.isInteger(minSamples)||minSamples<3)throw new RangeError("minSamples must be an integer of at least 3");
  if(!Number.isFinite(shrinkage)||shrinkage<0)throw new RangeError("shrinkage must be a non-negative finite number");
  const sampleIds=new Set<string>(),signals=new Set<string>();
  for(const sample of samples){
    if(!sample.sampleId||sampleIds.has(sample.sampleId))throw new Error("Correlation sample IDs must be non-empty and unique");
    sampleIds.add(sample.sampleId);
    for(const [name,value] of Object.entries(sample.signals)){
      if(!name)throw new Error("Correlation signal names must be non-empty");
      if(value!==null&&value!==undefined&&!Number.isFinite(value))throw new RangeError("Correlation values must be finite numbers");
      if(value!==null&&value!==undefined)signals.add(name);
    }
  }
  const names=[...signals].sort(),result:PairwiseCorrelationEstimate[]=[];
  for(let i=0;i<names.length;i++)for(let j=i+1;j<names.length;j++){
    const signalA=names[i]!,signalB=names[j]!;
    const pairs=samples.flatMap((sample)=>{
      const a=sample.signals[signalA],b=sample.signals[signalB];
      return typeof a==="number"&&typeof b==="number"?[[a,b] as const]:[];
    });
    if(pairs.length<minSamples)continue;
    const meanA=pairs.reduce((sum,pair)=>sum+pair[0],0)/pairs.length;
    const meanB=pairs.reduce((sum,pair)=>sum+pair[1],0)/pairs.length;
    let covariance=0,varianceA=0,varianceB=0;
    for(const [a,b] of pairs){const da=a-meanA,db=b-meanB;covariance+=da*db;varianceA+=da*da;varianceB+=db*db;}
    if(varianceA===0||varianceB===0)continue;
    const rawCorrelation=Math.max(-1,Math.min(1,covariance/Math.sqrt(varianceA*varianceB)));
    const correlation=Math.max(0,Math.min(1,rawCorrelation*pairs.length/(pairs.length+shrinkage)));
    result.push({signalA,signalB,samples:pairs.length,rawCorrelation,correlation});
  }
  return result;
}
export function estimateCorrelationGroups(
  estimates: readonly PairwiseCorrelationEstimate[],
  minCorrelation=0.25
): CorrelationGroupEstimate[] {
  if(!Number.isFinite(minCorrelation)||minCorrelation<0||minCorrelation>1)throw new RangeError("minCorrelation must be in [0, 1]");
  const pairMap=new Map<string,PairwiseCorrelationEstimate>(),signalNames=new Set<string>();
  for(const estimate of estimates){
    if(!estimate.signalA||!estimate.signalB||estimate.signalA===estimate.signalB)throw new Error("Correlation estimates require two distinct non-empty signal names");
    if(!Number.isInteger(estimate.samples)||estimate.samples<3)throw new RangeError("Correlation estimate sample counts must be integers of at least 3");
    if(!Number.isFinite(estimate.rawCorrelation)||estimate.rawCorrelation< -1||estimate.rawCorrelation>1||!Number.isFinite(estimate.correlation)||estimate.correlation<0||estimate.correlation>1)throw new RangeError("Invalid pairwise correlation estimate");
    const pairKey=[estimate.signalA,estimate.signalB].sort().join("\u0000");
    if(pairMap.has(pairKey))throw new Error("Duplicate pairwise correlation estimate: "+pairKey);
    pairMap.set(pairKey,estimate);signalNames.add(estimate.signalA);signalNames.add(estimate.signalB);
  }
  const remaining=new Set([...signalNames].sort()),groups:CorrelationGroupEstimate[]=[];
  for(const start of [...remaining]){
    if(!remaining.has(start))continue;
    const members=[start];remaining.delete(start);
    let expanded=true;
    while(expanded){
      expanded=false;
      for(const candidate of [...remaining].sort()){
        const compatibleWithAll=members.every((member)=>{
          const pair=pairMap.get([member,candidate].sort().join("\u0000"));
          return pair!==undefined&&pair.correlation>=minCorrelation;
        });
        if(compatibleWithAll){members.push(candidate);remaining.delete(candidate);expanded=true;break;}
      }
    }
    if(members.length<2)continue;
    const pairs:PairwiseCorrelationEstimate[]=[];
    for(let i=0;i<members.length;i++)for(let j=i+1;j<members.length;j++)pairs.push(pairMap.get([members[i]!,members[j]!].join("\u0000"))!);
    const correlation=pairs.reduce((sum,pair)=>sum+pair.correlation,0)/pairs.length;
    groups.push({id:"corr:"+JSON.stringify(members),signals:members,correlation,pairs});
  }
  return groups;
}

export interface CandidateEvidence {
  readonly candidate: string;
  readonly prior?: number;
  readonly evidence: readonly Evidence[];
  readonly allowed?: boolean;
}
export interface CandidateScore {
  readonly candidate: string;
  readonly score: number;
  readonly probability: number;
  readonly evidenceIds: readonly string[];
}
function provenanceKey(sources:readonly string[]):string{
  return JSON.stringify([...new Set(sources)].sort());
}
export function scoreCandidates(candidates: readonly CandidateEvidence[]): CandidateScore[] {
  const candidateNames = new Set<string>();
  const scored = candidates.map((candidate) => {
    if (candidateNames.has(candidate.candidate)) throw new Error(`Duplicate candidate identifier: ${candidate.candidate}`);
    candidateNames.add(candidate.candidate);
    const seenIds = new Set<string>();
    const seenProvenanceSets = new Set<string>();
    const groupedEvidence = new Map<string,{contributions:number[];correlation:number}>();
    let score = candidate.prior ?? 0;
    if (!Number.isFinite(score)) throw new RangeError(`Invalid prior for candidate ${candidate.candidate}`);
    const evidenceIds: string[] = [];
    if (candidate.allowed === false) return { candidate: candidate.candidate, score: Number.NEGATIVE_INFINITY, evidenceIds };
    for (const item of candidate.evidence) {
      if (!item.id) throw new Error("Evidence IDs must be non-empty");
      const reliability = item.reliability ?? 1;
      if (!Number.isFinite(item.weight) || !Number.isFinite(item.value) || !Number.isFinite(reliability) || reliability < 0 || reliability > 1) {
        throw new RangeError(`Invalid evidence values for ${item.id}`);
      }
      if (item.correlationGroup !== undefined && !item.correlationGroup.trim()) {
        throw new Error(`Correlation groups must be non-empty for ${item.id}`);
      }
      const correlation=item.correlation??1;
      if(!Number.isFinite(correlation)||correlation<0||correlation>1)throw new RangeError(`Invalid correlation for ${item.id}; expected a value in [0, 1]`);
      if(item.correlation!==undefined&&!item.correlationGroup)throw new Error(`Correlation coefficient for ${item.id} requires a correlation group`);
      const sources = [...new Set(item.provenance ?? [])];
      const sourceSet = sources.length ? provenanceKey(sources) : undefined;
      if (seenIds.has(item.id)) continue;
      if (sourceSet && seenProvenanceSets.has(sourceSet)) continue;
      const contribution=item.weight*item.value*reliability;
      if(item.correlationGroup){
        const group=groupedEvidence.get(item.correlationGroup);
        if(group&&Math.abs(group.correlation-correlation)>1e-12)throw new Error(`Conflicting correlation coefficients in group ${item.correlationGroup}`);
        const entry=group??{contributions:[],correlation};entry.contributions.push(contribution);groupedEvidence.set(item.correlationGroup,entry);
        if(!group||correlation<1)evidenceIds.push(item.id);
      } else score+=contribution;
      if (!Number.isFinite(score)) throw new RangeError(`Candidate score overflow for ${candidate.candidate}`);
      seenIds.add(item.id);
      if (sourceSet) seenProvenanceSets.add(sourceSet);
      if(!item.correlationGroup)evidenceIds.push(item.id);
    }
    for(const group of groupedEvidence.values()){
      const count=group.contributions.length;
      const sum=group.contributions.reduce((total,value)=>total+value,0);
      score+=count===1?sum:group.correlation===1?group.contributions[0]!:sum/(1+group.correlation*(count-1));
    }
    if(!Number.isFinite(score))throw new RangeError(`Candidate score overflow for ${candidate.candidate}`);
    return { candidate: candidate.candidate, score, evidenceIds };
  });
  const finite = scored.filter((item) => Number.isFinite(item.score));
  if (finite.length === 0) return scored.map((item) => ({ ...item, probability: 0 }));
  const max = Math.max(...finite.map((item) => item.score));
  const exps = finite.map((item) => Math.exp(item.score - max));
  const total = exps.reduce((a, b) => a + b, 0);
  const probabilities = new Map(finite.map((item, index) => [item.candidate, exps[index]! / total]));
  return scored.map((item) => ({ ...item, probability: probabilities.get(item.candidate) ?? 0 }));
}
