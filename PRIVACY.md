# Privacy

Sketchover runs on your machine. It has no telemetry and no server of its own, and it sends nothing it captures anywhere.

## What a capture holds

Each recorded step in `.sketchover/flows/<flow>/steps/<NN>/` holds:

- `screenshot.png`: the page as you saw it, without the recording bar.
- `dom.html` and `styles.css`: a copy of the page's DOM and all its CSS, including text, links and form fields.
- `step.json`: the URL, the page title, the window size and what you clicked or rested the pointer on: its selector, its text, its accessible name and, in React dev builds, the component's name.

Fonts and images the pages use are saved in `.sketchover/flows/<flow>/assets/`. Canvases and frames are saved as images.

A plan in `.sketchover/plans/<plan>/` holds copies of the steps it changed, your chat with the agent, the operations, and `plan.html`, which includes the agent's notes. The catalog in `.sketchover/catalog.json` holds your design system's component names, props and tokens, and markup from your Storybook stories.

## Where it stays

Everything is written to `.sketchover/` in your project. `sketchover open` and `sketchover listen` add `.sketchover/` to the project's `.gitignore`, so captures are not committed unless you change that.

## What goes to your agent's model

Sketchover does not talk to any model. Your coding agent does: when it plans with you, it reads the screenshots, the `dom.html` files and your chat messages, and sends what it reads to its model, under that agent's own terms. Treat a capture like any other file you show your agent.

## What masking covers, and what it does not

Masking is on by default. `--no-mask-inputs` or `capture.maskInputs: false` turns it off.

It replaces with asterisks, in the DOM copy and in the screenshot:

- the values of text fields, text areas and editable areas;
- anything you typed during the recording, at least 3 characters long, wherever the page repeats it, also in URLs.

It does not cover customer data in ordinary page text: names, addresses, order details or anything else the app shows that you did not type during the recording. Images, canvases and frames are not masked either. That is why Sketchover warns you before the first recording, and why you should record on test data where you can.

## The browser extension

Chrome says the extension can read and change your data on all websites. It needs that to save a page with the images and fonts it takes from other sites. It reads nothing until you click its icon on a tab, and it records only after you press **Record**, in that tab and the tabs you open from it. Click the icon again to put it away.

It sends captures only to `sketchover listen` on your own computer (`127.0.0.1`), which accepts nothing from web pages. To load a page's images and fonts again, it asks the sites they came from, with your cookies.

## The browser profile

`sketchover open` uses its own Chromium profile in `~/.sketchover/profile`, so that you log in to your app only once. That folder holds your login cookies and site data. It is outside your project so it is never committed. Delete the folder to log out everywhere.
