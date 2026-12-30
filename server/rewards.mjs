import {randomInt} from 'node:crypto';
export const TARGET=100000, QUOTA=1200, YUAN=5;
// Sample without replacement. Call only on a new approval in the review transaction.
export function wins(approved,awarded){
  const left=TARGET-approved;
  const remaining=QUOTA-awarded;
  if(left<=0||remaining<=0)return false;
  if(remaining>left)throw Error('奖池数量异常');
  return randomInt(left)<remaining;
}
