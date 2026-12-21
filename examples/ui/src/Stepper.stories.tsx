import type { Meta, StoryObj } from '@storybook/react-vite'
import { Stepper } from './Stepper.tsx'

export default { component: Stepper } satisfies Meta<typeof Stepper>

export const Default: StoryObj<typeof Stepper> = { args: { steps: 4, current: 2, labels: ['Cart', 'Delivery', 'Details', 'Review'] } }
export const Compact: StoryObj<typeof Stepper> = { args: { steps: 4, current: 2, variant: 'compact' } }
