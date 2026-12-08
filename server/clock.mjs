// 日期索引统一使用上海时区，避免云主机的系统时区改变今日日期。
export const timeZone = "Asia/Shanghai";
const formatter = new Intl.DateTimeFormat("sv-SE", {
  timeZone, year:"numeric", month:"2-digit", day:"2-digit"
});
export const localDay = (when = new Date()) => formatter.format(when);

