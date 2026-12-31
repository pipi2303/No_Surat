// Only retain fields required for operational review. Unknown payload shapes are omitted.
const fields: Record<string, string[]> = {
  LETTER: ['id','letterCode','officialNumber','category','status','letterDate','registrationDate',
    'departmentId','letterTypeId','classificationId','numberingRuleId','sequenceNumber','cancelledAt'],
  ATTACHMENT: ['id','letterId','fileSize','mimeType'],
  USER: ['id','roleCode','departmentId','isActive','customRoleId'],
  CUSTOM_ROLE: ['id','name','base','grants','revision'],
  COMPANY_SETTINGS: ['id','companyCode','companyName'],
  CLASSIFICATION: ['id','code','name','confidentialityLevel','isActive'],
  LETTER_TYPE: ['id','code','name','allowedCategories','isActive'],
  DEPARTMENT: ['id','code','name','isActive'],
  NUMBERING_RULE: ['id','name','category','formatTemplate','scopeType','resetPeriod','digitPadding',
    'separator','dateSource','isActive','effectiveDate'],
  TENANT: ['plan','addons','blocked','disabled','term','limits'],
  META: ['count','provider','factor','changedFields'],
};
const nested: Record<string,string[]> = {
  limits: ['users','registrations','departments','storage'], term: ['kind','until'],
};

export function auditText(value: string) {
  return value.replace(/[^\s()<>@]+@[^\s()<>@]+/g, '[email]');
}

function pick(value: unknown, allowed: string[]): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return result;
  for (const key of allowed) {
    if (!Object.hasOwn(value,key)) continue;
    const v = (value as Record<string,unknown>)[key];
    if (v == null || typeof v === 'boolean' || typeof v === 'number') result[key] = v;
    else if (nested[key]) result[key] = pick(v,nested[key]);
    else if (typeof v === 'string') result[key] = auditText(v);
    else if (v instanceof Date) result[key] = v.toISOString();
    else if (Array.isArray(v)) result[key] = v.filter(x => typeof x === 'string').map(auditText);
  }
  return result;
}

export function auditJson(entity: string, value: unknown) {
  if (!Object.hasOwn(fields,entity)) return null;
  const clean = pick(value,fields[entity]);
  return Object.keys(clean).length ? JSON.stringify(clean) : null;
}

export function auditDescription(entity: string, description: string) {
  if (entity === 'LETTER') description = description.replace(/ \([\s\S]*$/, '');
  if (entity === 'ATTACHMENT') description = description.replace(/"[\s\S]*"/, '[berkas]');
  return auditText(description);
}

export function safeAudit<T extends {entityType:string; description:string; reason?:string|null;
  beforeValueJson?:string|null; afterValueJson?:string|null; metadataJson?:string|null}>(row:T) {
  const clean = (entity:string, json?:string|null) => {
    try { return json ? auditJson(entity, JSON.parse(json)) : null; }
    catch { return null; }
  };
  return {...row, description:auditDescription(row.entityType,row.description),
    reason:row.reason ? auditText(row.reason) : null,
    beforeValueJson:clean(row.entityType,row.beforeValueJson),
    afterValueJson:clean(row.entityType,row.afterValueJson),
    metadataJson:clean('META',row.metadataJson)};
}
