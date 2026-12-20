import react from '@vitejs/plugin-react'
import tailwind from '@tailwindcss/vite'
import { defineConfig, type Connect } from 'vite'

// Answers the review page, which asks for the order status forever.
const status: Connect.NextHandleFunction = (_request, response) => {
  response.setHeader('content-type', 'application/json')
  response.end(JSON.stringify({ status: 'open' }))
}

export default defineConfig({
  root: import.meta.dirname,
  plugins: [
    react(),
    tailwind(),
    {
      name: 'order-status',
      configureServer: ({ middlewares }) => void middlewares.use('/api/status', status),
      configurePreviewServer: ({ middlewares }) => void middlewares.use('/api/status', status),
    },
  ],
  build: {
    rolldownOptions: { input: ['index.html', 'delivery.html', 'details.html', 'review.html'].map((page) => `${import.meta.dirname}/${page}`) },
  },
})
