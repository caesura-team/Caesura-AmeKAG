import { expect, it } from 'vitest'
import { composeIntro, example, validateProjectName } from './intro'

it('emits one wait at the opening and routes to two separately editable endings', () => {
  const { story } = composeIntro(example)
  // [ch] suspends the interpreter by itself. A following [p] would consume
  // another click without a visible change before the two choices appeared.
  expect(story).toContain('[ch text="' + example.line + '"]\n[select]\n')
  expect(story.match(/^\[end\]$/gm)).toHaveLength(2)
  expect(story).not.toContain('[cl]')
  expect(story.match(/^\[er\]$/gm)).toHaveLength(2)
  expect(story).toContain('[sel target=*return_ticket text="' + example.first + '"]')
  expect(story).toContain('[sel target=*keep_ticket text="' + example.second + '"]')
})

it('selects only the exact dialogue text in UTF-16, even when the KAG delimiter changes', () => {
  for (const line of ['text', '  进站 🚃 ', '"', "他问：\"I'm here\" ]=]", 'a\\', '雪「[end]」和 🌜']) {
    const { story, start, end } = composeIntro({ ...example, line })
    expect(story.slice(start, end)).toBe(line)
    expect(story.slice(0, start)).toMatch(/\[ch text=(?:"|'|\[=+\[)$/)
  }
})

it('rejects supported runtime interpolations without rejecting ordinary price and percentage text', () => {
  for (const field of ['line', 'first', 'second']) {
    for (const token of ['$f.name', '%f.ticket%', '$sf.flag', '%abc.key%']) {
      expect(() => composeIntro({ ...example, [field]: '号码 ' + token })).toThrow('纯文字')
    }
    expect(() => composeIntro({ ...example, [field]: '$12，优惠 10%！' })).not.toThrow()
  }
})

it('keeps valid multilingual names and rejects reserved devices, separators and overlong names', () => {
  for (const name of ['月台', '-清晨 04', 'A'.repeat(120), '文'.repeat(40)]) expect(() => validateProjectName(name)).not.toThrow()
  for (const name of ['Nul', 'COM¹.png', 'Aux .txt', 'lpt0', 'CLOCK$', 'a:b', 'x\u0080', '题目.', '文'.repeat(41)]) {
    expect(() => validateProjectName(name)).toThrow()
  }
})
