/** 부른 뒤로 이 프로세스가 쓴 CPU 시간(ms). 다른 시험과 함께 돌 때 차례를 기다린 시간은 세지 않는다 */
export function cpuTimer(): () => number {
  const at = process.cpuUsage();
  return () => {
    const { user, system } = process.cpuUsage(at);
    return (user + system) / 1000;
  };
}
