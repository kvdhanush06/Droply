# Droply

## Short Description

Droply transfers files, folders, and text directly between devices using WebRTC. The server handles connection signaling; transfer payloads move between the devices.

## Main Features

- Send one or multiple files, folders, and text between paired devices.
- Pair devices with room codes, shareable links, QR codes, or the native share action.
- Review and accept incoming transfer offers before receiving files.
- Optionally protect transfers with a password and end-to-end encryption.
- Resume supported transfers after temporary connection interruptions, with **16 KiB chunked streaming** and progress details.
- Verify completed file transfers with SHA-256 integrity checks.
- Send files directly over a WebRTC DataChannel; use a configured TURN service when direct connectivity is unavailable.

## Project Layout

~~~
backend/             Node.js and TypeScript signaling server
frontend/            React and TypeScript application
scripts/             Project utilities
Dockerfile           Container image
render.yaml          Render service configuration
package.json         Workspace scripts and dependencies
~~~

## Local Development

Requirements: Node.js 20 or later and npm.

From the repository root:

~~~sh
npm ci
npm run dev
~~~

The backend runs on port 3000 and the Vite frontend runs on port 5000.

## Production Builds

Build the frontend and backend, then start the server:

~~~sh
npm ci --include=dev
npm run build
npm start
~~~

For Docker, build and run the image from the repository root:

~~~sh
docker build -t droply .
docker run -p 3000:3000 droply
~~~

## License

MIT. See the LICENSE file.

## Live Links

- Hosted app: [droply.allkvd.dev](https://droply.allkvd.dev/)

## Creator

- Built and published by Venkata Dhanush Kakarlamudi, publishing products as AllKVD (an individual, not a company).
- Email: [admin@allkvd.dev](mailto:admin@allkvd.dev)
- Website: [allkvd.dev](https://allkvd.dev/)
- GitHub: [kvdhanush06](https://github.com/kvdhanush06)
- Personal portfolio: [portfolio.allkvd.dev](https://portfolio.allkvd.dev/)
- AllKVD landing page: [allkvd.dev](https://allkvd.dev/)
