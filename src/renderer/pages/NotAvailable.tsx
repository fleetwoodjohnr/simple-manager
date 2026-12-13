import { Card, PageHeader } from '../ui'
import type { Section } from '../app/sections'

/** A section that is not built yet: says so plainly and offers no controls (spec §39: no fake buttons). */
export function NotAvailable({ section }: { section: Section }) {
  return (
    <>
      <PageHeader title={section.label} description={section.summary} />
      <Card>
        <p className="text-[13px] leading-relaxed text-text-2">
          <b className="text-text">Not available yet.</b> This section arrives in a later version of Simple Manager. Until then, nothing here reads or changes your computer.
        </p>
      </Card>
    </>
  )
}
