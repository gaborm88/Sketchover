import type { Meta, StoryObj } from '@storybook/react-vite'
import { Tooltip } from './Tooltip.tsx'

// The package does not export Tooltip, so the catalog leaves it out.
export default { component: Tooltip } satisfies Meta<typeof Tooltip>

export const Default: StoryObj<typeof Tooltip> = { args: { text: 'Free returns within 30 days' } }
