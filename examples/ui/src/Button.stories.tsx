import type { Meta, StoryObj } from '@storybook/react-vite'
import { Button } from './Button.tsx'

export default { component: Button } satisfies Meta<typeof Button>

export const Primary: StoryObj<typeof Button> = { args: { children: 'Continue', variant: 'primary' } }
export const Secondary: StoryObj<typeof Button> = { args: { children: 'Back', variant: 'secondary' } }
