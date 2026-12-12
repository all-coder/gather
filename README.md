# Gather

Gather is an AI-powered, graph-based event management and coordination platform.

## Use case

Managing events involves coordinating departments, managers, volunteers, vendors, activities and tasks. Gather brings these relationships together in an interactive graph, allowing organizers to explore responsibilities, schedules and operational dependencies.

The integrated AI assistant helps organizers retrieve information, identify scheduling conflicts, plan activities and propose operational changes through interactive selections and confirmations.

## How it uses Relate

- **Mode:** Single file
- **Why this mode:** We chose single-file mode to preserve event data and relationships across sessions in a self-contained, portable Relate database. This simplifies deployment, backup and restoration while allowing the complete event graph, including committed operational changes, to be easily shared, inspected and reused without managing multiple database files.
- **What the graph models:** Events, departments, managers, coordinators, volunteers, vendors, activities, tasks, resources and their operational relationships. Gather uses Cypher to retrieve information, traverse relationships and execute user-confirmed changes. Committed changes are reflected in the contextual graph and agenda.

## Setup and run

### Prerequisites

- Node.js 24 or newer
- npm
- NVIDIA NIM API key

### Installation

Clone the repository, navigate to the project directory and install the dependencies:

```bash
git clone https://github.com/all-coder/gather.git
cd gather
npm install
```

### Environment configuration

Create a `.env` file in the project root with the following configuration:

```env
NVIDIA_NIM_API_KEY=
NVIDIA_MODEL=nvidia/nemotron-3-ultra-550b-a55b
NVIDIA_BASE_URL=https://integrate.api.nvidia.com/v1
TO_PERSIST=False
LOAD_BACKUP=False
```

Provide your NVIDIA NIM API key.

- `TO_PERSIST`: Set to `True` to retain database changes across sessions. Otherwise, changes are discarded when the application shuts down cleanly.
- `LOAD_BACKUP`: Set to `True` to restore the original database backup on startup. Leave it disabled unless a valid original backup is available.

### Database initialization

If `data/gather.rl` is not available, initialize the sample event database:

```bash
npm run seed
```

Skip this step if the database already exists.

### Run locally

```bash
npm run dev
```

Open [http://localhost:5173](http://localhost:5173) in your browser.

### Build and run

```bash
npm run build
npm start
```

### Try the assistant

Explore the demonstration event graph and try asking:

- Who manages the Workshops department, and what are their responsibilities?
- Help me schedule a new 60-minute workshop called Physical AI and assign a suitable manager.

## Where the data lives

The persistent Relate database is stored at:

`data/gather.rl`

The sample event dataset is available in `data/seed/`.

With persistence enabled, confirmed operational changes are retained in the `.rl` file. The database can also be independently inspected using the Relate CLI.