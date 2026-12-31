[![Galantis Engine for n8n](https://raw.githubusercontent.com/GalantisHQ/galantis-engine-n8n/main/.github/cover.png)](https://www.galantis.com/engine/n8n)

# Galantis Engine for n8n

[![npm version](https://img.shields.io/npm/v/n8n-nodes-galantis-engine?label=npm&color=143cff)](https://www.npmjs.com/package/n8n-nodes-galantis-engine) [![License: MIT](https://img.shields.io/badge/license-MIT-143cff)](LICENSE.md)

[Guide for n8n](https://www.galantis.com/engine/n8n) · [Documentation](https://www.galantis.com/engine/docs) · [Get an API key](https://console.engine.galantis.com/sign-up)

Send email and WhatsApp messages from your n8n workflows, and start a workflow when a message is delivered, an email bounces, or a person answers on WhatsApp. Receiving email opens soon.

This is the n8n community node of [Galantis Engine](https://www.galantis.com/engine), one API for email and WhatsApp. You send from your own domain or your own number, and see each step of a message.

[n8n](https://n8n.io/) is a [fair-code licensed](https://docs.n8n.io/sustainable-use-license/) workflow automation platform.

[Installation](#installation) | [Operations](#operations) | [Credentials](#credentials) | [Compatibility](#compatibility) | [Usage](#usage) | [Resources](#resources) | [Version history](#version-history)

## Installation

In n8n, open **Settings**, **Community nodes**, choose **Install** and fill in `n8n-nodes-galantis-engine`. The [installation guide](https://docs.n8n.io/integrations/community-nodes/installation/) of n8n shows each step.

**No Install button?** From version 3, n8n installs only packages that it has verified, unless you say otherwise. On a server of your own, set `N8N_UNVERIFIED_PACKAGES_ENABLED=true` and start n8n again.

## Operations

### Galantis Engine

| Resource | Operation | What it does |
| --- | --- | --- |
| Email | Send | Sends one email to one person, with files, labels and a time of your choice |
| Email | Reply | Answers an email that came in, in the same conversation. Opens soon |
| WhatsApp Message | Send Template | Writes first, with a template that Meta approved |
| WhatsApp Message | Send Text | Answers in your own words, for 24 hours after the person wrote to you |
| Sent Message | Get | Gives the status of a message, and each step with its time |
| Sent Message | Get Many | Lists messages, to one person, by status, channel, category or date |
| Received Message | Get | Reads a WhatsApp message that came in. Email opens soon |
| Received Message | Get Many | Lists what came in, from one person, by channel or date, or as the answer to one message. Each comes with its first 200 characters: Get gives the whole message |

You can give the node to an AI Agent as a tool.

### Galantis Engine Trigger

Starts a workflow on the events you choose: Answer Received, Bounced, Canceled, Delivered, Delivery Delayed, Failed, Read, Refused, Reported as Spam and Sent.

The node makes its own webhook endpoint when you publish the workflow, and removes it when you unpublish. It checks the signature of each call before anything starts.

## Credentials

1. [Sign up](https://console.engine.galantis.com) for Galantis Engine. You get a sandbox key at once, without a domain and without a card.
2. In n8n, make a credential of the type **Galantis Engine API** and paste the key.
3. Choose **Save**. n8n then tests the key: it asks the API what the key may do, and nothing is sent.

Which key you need:

| You want to | Key |
| --- | --- |
| Try it, and reach nobody | A sandbox key. It has full access |
| Send to real people | A production key |
| Read messages, reply, or start a workflow | A production key with full access. The one you get when you sign up can only send, so make a second one in the console |

## Compatibility

Built with `@n8n/node-cli` 1.7.4 against `n8n-workflow` 3.7.3, and tried in n8n 3.7.8 and 2.50.20. The package has no run-time dependencies.

Galantis Engine calls the trigger from outside, so your n8n needs a public https address.

## Usage

### Your first email

Take a sandbox key and send to `delivered@test.galantisemail.com`. Nobody gets it. Then read the message with **Sent Message: Get** and the `id` from the answer: you see each step with its time, from `accepted` to `delivered`.

`bounced@test.galantisemail.com` bounces each time, so you can test your alert. All test names stand on [the page of the sandbox](https://www.galantis.com/engine/sandbox).

### The number a WhatsApp message leaves from

A WhatsApp message leaves from the default number of your project. Do you have more than one? Choose another under **Options**, **Sending Number**. The list shows each number that can send, with its name. To take the number from an earlier step, choose **By ID**.

- **An empty list** means that your project has no number yet. Connect one in [the console](https://console.engine.galantis.com).
- **A key that may not read the numbers** needs the right `connections:read`, and a key with full access has it. Without it you can still fill in the ID.

### When a message is refused

Galantis Engine can take the call and still refuse the message, for example because the address bounced before. The node then turns red, with the reason and what you can do. Do you want to handle it in the workflow? Set the option **When Refused** to **Go On**, and read `status` and `decision` in the next node.

As a tool of an AI Agent, the node gives the agent the reason and what to do as `error` and `fix`. The agent can then tell the person why nothing was sent.

When a field is wrong, the message names the field, and the sentence under it says what to do.

### Nothing is sent twice

Each message carries a key. Within 24 hours, the same key gives the same answer and sends nothing new.

- **Email: Send** and **WhatsApp Message**: the node makes the key from the execution, the run of the node in it, and the number of the item. **Retry On Fail** is safe to turn on: a second try is the same message.
- **Email: Reply**: the key comes from the email it answers. One node answers an email once, also when the same event comes twice.
- **As a tool of an AI Agent**: the words of the message are part of the key too. Two emails in one run both go. The same email twice goes once.

If you run a workflow again from the list of executions, n8n gives it a new number, and the message goes again. The same goes for a run that stopped because no answer came: look first whether the message went, with **Sent Message: Get Many**. To send nothing twice in a new run either, fill in the option **Idempotency Key** with something of your own, such as `order-{{ $json.number }}-packed`. Put no personal data in it.

### Answers

With **Answer Received**, the trigger reads what came in and gives it as `received`:

```json
{
  "event": "message.received",
  "data": { "type": "text", "content": { "body": "Can you leave it with the neighbours?" } },
  "received": {
    "channel": "whatsapp",
    "from": "+12025550123",
    "text": "Can you leave it with the neighbours?",
    "contact_id": "0199a1b2-3c4d-7e5f-8a9b-0c1d2e3f4a5b",
    "received_at": "2026-12-28T09:12:00Z"
  }
}
```

Receiving email opens soon. The answer to an email then comes in the same way.

### One endpoint for each trigger

Each published workflow with a trigger holds one webhook endpoint in your project. When you test the trigger, it takes a second one for as long as it listens. The Free plan has 1 endpoint, Pro 5, Scale 10 and Volume 25. On Free, unpublish the workflow before you test its trigger.

### Example workflows

Choose **Import JSON** in the menu of a workflow. In n8n 2, that is **Import**, **From file**. The files hold no keys, and a note in each says what to change.

- [Order email, and the answer back in the flow](examples/order-email-and-its-answer.json). The order email goes out. The answer comes back when receiving email opens, soon
- [Alert on a bounce](examples/alert-on-a-bounce.json)
- [An AI agent that sends email](examples/agent-that-sends.json)

## Resources

- [Galantis Engine for n8n](https://www.galantis.com/engine/n8n): how it works, with examples
- [Webhooks and their events](https://www.galantis.com/engine/messaging/guides/webhooks) and [who you can message](https://www.galantis.com/engine/messaging/guides/who-you-can-message)
- [How to install a community node](https://docs.n8n.io/integrations/#community-nodes), in the documentation of n8n
- [Documentation](https://www.galantis.com/engine/docs) and [every error with its fix](https://www.galantis.com/engine/messaging/errors)
- For AI assistants and coding agents: [llms.txt](https://www.galantis.com/engine/llms.txt). Every page of the documentation is also there as Markdown: add `.md` to its address
- Questions: support@galantis.com, or [an issue on GitHub](https://github.com/GalantisHQ/galantis-engine-n8n/issues)

## Version history

### 1.0.2

GitHub builds and publishes this version, and npm shows from which commit. An AI Agent now hears why a message was refused and what to do about it. The help texts say what opens soon, and how large the HTML of a marketing email can be.

### 1.0.1

The package is now called `n8n-nodes-galantis-engine`. Nothing else changed.

### 1.0.0

The first version: Galantis Engine and Galantis Engine Trigger.

## License

[MIT](LICENSE.md). Galantis is a trade name of DigiFist BV, Antwerp, Belgium. n8n is a trademark of its owner. This node is made by Galantis, not by n8n.
