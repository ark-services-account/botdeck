# Work with T3 Code

BotDeck and [T3 Code](https://github.com/pingdotgg/t3code) stay separate apps, each with its own
data. They speak the same protocol, so they can be joined in two ways. Use either or both. T3 Code
has to be recent: update it if BotDeck says the other machine is too old.

## See your T3 Code threads in BotDeck

Your browser connects to both, and T3 Code's projects appear under **Projects and threads**.

1. In T3 Code, open **Settings → Sharing & access** and create a pairing link.
2. In BotDeck, open **Settings → Environments → Add environment** and paste it.

Do this once on each device. Bots gain nothing from it.

## Let bots hand work to T3 Code

A bot can then find your projects, start a coding job in T3 Code, follow it and report back.

1. If BotDeck runs in its container, open the way to that one machine. Bots stay blocked from the
   rest of your network:

   ```sh
   deploy/bots/scripts/link-t3.sh https://your-machine.your-tailnet.ts.net
   ```

2. In T3 Code, create a pairing link as above.
3. In BotDeck, open **Settings → Environments → Linked environments → Link**, paste it and choose
   what bots may do there.

A job never gets more freedom than the link allows, nor more than the bot has itself. With **Full
access** on the link, a bot set to **Never ask** starts jobs that also never ask. A bot set to **Ask
me first** starts jobs that wait for you. The bot's chat and the job's panel in BotDeck say so.
Answer in T3 Code, or press **Connect to interact** in the panel and answer there. That signs this
browser in to T3 Code, so press it only on a device you trust. One message from you lets a bot start or message
threads at most 40 times.

**Know what you are giving.** A web page or email can trick a bot. A bot that never asks, on a link
with full access, can then run any code on the T3 Code machine as your user, and that includes
reading its files and secrets. Choose a lower access level, or **Ask me first**, for bots that read
things from strangers.

To undo it, use **Forget** on the link, then run `deploy/bots/scripts/link-t3.sh --remove`.
