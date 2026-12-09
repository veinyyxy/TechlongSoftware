import { createHash } from 'node:crypto';

const exportNamePattern = /^TechlongSandboxPlatformFirstOpenSharedV1-[A-Za-z0-9]+$/;
const errorLine = /^(?:aws: \[ERROR\]: )?An error occurred \(([A-Za-z0-9_.-]{1,80})\) when calling the ListImports operation(?: \(reached max retries: 0\))?: ([^\r\n]+)$/;

/** Project one actual AWS CLI result without logging raw output or treating a generic ValidationError as evidence. */
export function projectFirstOpenSharedTrialListImportsResult({ exportName, result } = {}) {
  if (!exportNamePattern.test(exportName ?? '') || !Number.isInteger(result?.status) || result.error || result.signal) {
    throw Error('T42_TRIAL_LIST_IMPORTS_RESULT_SCOPE');
  }
  if (result.status === 0) {
    let response;
    try { response = JSON.parse(result.stdout); } catch { throw Error('T42_TRIAL_LIST_IMPORTS_RESPONSE'); }
    if (!Array.isArray(response?.Imports) || !response.Imports.every(name => typeof name === 'string') ||
        (response.NextToken !== undefined && response.NextToken !== null && response.NextToken !== '')) {
      throw Error('T42_TRIAL_LIST_IMPORTS_RESPONSE');
    }
    return { state: response.Imports.length === 0 ? 'NO_IMPORTERS' : 'ACTIVE_IMPORTERS', exportName,
      source: 'complete-list-imports-response', activeImports: response.Imports.length };
  }

  const match = typeof result.stderr === 'string' && errorLine.exec(result.stderr.trim());
  if (!match) return { state: 'UNCONFIRMED', exportName, source: 'unrecognized-list-imports-error' };
  const [, providerCode, diagnostic] = match;
  const providerDiagnosticSha256 = createHash('sha256').update(diagnostic).digest('hex');
  const subjectNames = [exportName, `"${exportName}"`, `'${exportName}'`];
  const noImporters = subjectNames.some(subject => diagnostic === `Export ${subject} is not imported by any stack` ||
    diagnostic === `Export ${subject} is not imported by any stack.`);
  if (providerCode === 'ValidationError' && noImporters) {
    return { state: 'NO_IMPORTERS', exportName, source: 'exact-list-imports-no-importers-diagnostic',
      activeImports: 0, providerCode, providerDiagnostic: diagnostic, providerDiagnosticSha256 };
  }
  return { state: 'UNCONFIRMED', exportName, source: 'other-list-imports-error', providerCode, providerDiagnosticSha256 };
}
