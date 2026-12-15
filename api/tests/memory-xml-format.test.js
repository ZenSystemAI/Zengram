// The <memory ...> blocks that /reflect, /research and consolidation put in
// their prompts escape every attribute and the text.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { formatMemoriesXml } from '../src/services/research-retrieval.js';
import { formatConsolidationMemoriesXml } from '../src/services/consolidation-utils.js';

// A value with each character the formatters escape.
const special = 'a "b" <c> & \'d\'';

const point = {
  id: special,
  payload: {
    type: special,
    source_agent: special,
    client_id: special,
    knowledge_category: special,
    created_at: special,
    text: special,
  },
};

// The output is one <memory> block, with quotes only around the attribute
// values.
function assertSingleCleanBlock(xml, attributeCount) {
  assert.equal(xml.match(/<memory\b/g).length, 1);
  assert.equal(xml.match(/<\/memory>/g).length, 1);
  assert.equal(xml.includes('<c>'), false);
  assert.equal(xml.match(/"/g).length, attributeCount * 2);
  assert.equal(xml.includes("'"), false);
  assert.ok(xml.includes('&quot;') && xml.includes('&lt;') && xml.includes('&gt;') && xml.includes('&amp;') && xml.includes('&apos;'));
}

describe('memory prompt formatting', () => {
  it('escapes every memory attribute and the text for /reflect and /research', () => {
    const xml = formatMemoriesXml([point]);
    assertSingleCleanBlock(xml, 5);
    assert.ok(xml.startsWith('<memory id="a &quot;b&quot; &lt;c&gt; &amp; &apos;d&apos;" type='));
  });

  it('escapes every memory attribute and the text for consolidation', () => {
    const xml = formatConsolidationMemoriesXml([point]);
    assertSingleCleanBlock(xml, 6);
    assert.ok(xml.startsWith('<memory id="a &quot;b&quot; &lt;c&gt; &amp; &apos;d&apos;" type='));
  });

  it('keeps ordinary memories unchanged', () => {
    const plain = {
      id: '3f2b8c1e-9d4a-4b6f-8e2a-1c5d7f9a0b3e',
      payload: {
        type: 'fact', source_agent: 'claude-code', client_id: 'acme',
        knowledge_category: 'technical', created_at: '2026-12-15T13:45:12.345Z', text: 'Port is 8084',
      },
    };
    assert.equal(
      formatMemoriesXml([plain]),
      '<memory id="3f2b8c1e-9d4a-4b6f-8e2a-1c5d7f9a0b3e" type="fact" agent="claude-code" client="acme" created="2026-12-15T13:45:12.345Z">\nPort is 8084\n</memory>'
    );
    assert.equal(
      formatConsolidationMemoriesXml([plain]),
      '<memory id="3f2b8c1e-9d4a-4b6f-8e2a-1c5d7f9a0b3e" type="fact" agent="claude-code" client="acme" knowledge_category="technical" created="2026-12-15T13:45:12.345Z">\nPort is 8084\n</memory>'
    );
  });

  it('renders missing and non-string attribute values as text', () => {
    const xml = formatConsolidationMemoriesXml([{ id: 7, payload: { text: 'a', created_at: undefined } }]);
    assert.ok(xml.startsWith('<memory id="7" type="" agent="" client="" knowledge_category="" created="">'));
  });
});
