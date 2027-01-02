// Only condense the application's structured fallback. Keep raw messages intact
// for exports and follow-ups. Never discard specific limitations or citations.
export function advisoryDisplay(text: string) {
  const lines = text.split('\n');
  if (lines[0] !== '### Statutory Compliance & Legal Authority' ||
      !lines[2]?.startsWith('**Whole-question status:**')) return lines;
  const output: string[] = [];
  const unknown = new Set<string>();
  const topics = new Set<string>();
  const incomplete = /incomplete|unconfirmed|unresolved/i.test(lines[2]);
  let subject = '';
  for (const line of lines.slice(3)) {
    if (!line.trim()) continue;
    const issue = line.match(/^\*\*(.+)\*\* \(party in scope: .+\)$/);
    if (issue) {
      subject = issue[1];
      topics.add(subject);
      output.push(line);
      continue;
    }
    if (line.startsWith('**Status:**')) {
      if (/incomplete|unresolved|insufficient/i.test(line)) output.push('Check how this guidance applies to your circumstances.');
      continue;
    }
    if (line === '**Whole-question gaps:**' || line.startsWith('**Material evidence gaps:**') ||
        line === '- Some requested topics could not be matched to official guidance.') continue;
    if (subject && line === '- **Application unresolved:** For ' + subject +
        ', case-specific treatment or calculation has not been verified. The relevant facts and statutory conditions still need to be established.') {
      unknown.add(subject);
      continue;
    }
    const detail = line.replace(/^- (?:\*\*Evidence gap:\*\* )?/, '');
    const generic = 'Available evidence does not establish complete coverage for this issue; supported official guidance remains separately verifiable.';
    if (detail === generic && subject) { unknown.add(subject); continue; }
    const topic = detail.match(/^(.+?): (?:No reviewed topic was resolved for this issue|A material concept without a reviewed topic was not assigned to a uniquely matching requested issue|A requested issue was not assigned to a supported topic|A taxonomy topic remained unresolved because no validated requested issue claimed it)\.?$/);
    if (topic || detail.endsWith(': ' + generic)) {
      unknown.add(topic?.[1] ?? detail.slice(0,-generic.length-2));
      continue;
    }
    output.push(line.replace('- **Evidence gap:** ', '- **To confirm** · ').replace('- **Application unresolved:** ', '- **Before applying this rule** · '));
  }
  const missing = [...unknown].filter(name => ![...topics].some(t => t !== name && unknown.has(t) && t.toLowerCase().split(' ').includes(name.toLowerCase())));
  if (missing.length && topics.size > 0 && [...topics].every(name => unknown.has(name)) && !text.includes('**Source:**') && !text.includes('rule explanation:**')) {
    const remaining = output.filter(line => !line.startsWith('#### ') && !line.includes('** (party in scope: ') &&
      line !== 'Check how this guidance applies to your circumstances.');
    return ['I couldn’t verify the following points from official guidance.', ...missing.map(name => '- '+name),
      ...remaining, 'Please check the applicable official guidance before relying on a treatment.'];
  }
  if (missing.length) output.push('**Still to confirm**', ...missing.map(name => '- '+name));
  else if (incomplete) output.push('Some parts of the request remain unconfirmed. Check the applicable conditions before acting.');
  return output;
}
