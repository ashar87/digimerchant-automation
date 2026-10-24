/**
 * The old Agent tab, and later the "Credit with Agent" card on the Payments
 * page, are gone (Owner's call). Its address is kept so old links still land
 * somewhere.
 */
export function agentPage() {
  return { redirect: '/payments' };
}
