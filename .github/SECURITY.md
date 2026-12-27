# Security policy

BotDeck gives AI bots a shell, a browser and your provider sign-ins, so we want to hear about holes.

**Report in private:** open the repository's **Security** tab and choose
[**Report a vulnerability**](https://github.com/ark-services-account/botdeck/security/advisories/new).
Please do not open a public issue or pull request for it.

Say which commit you tested, how BotDeck was running (container or source), what an attacker needs to
start with, and what they get. A short proof on a throwaway install helps a lot. Never test on
someone else's.

There is no bounty and no promised reply time. Only the latest commit
on `main` gets fixes.

If the problem is also in T3 Code without BotDeck's changes, report it to T3 Code as well, through
[their policy](https://github.com/pingdotgg/t3code/security/policy).

[SECURITY.md in the root](../SECURITY.md) says who is trusted with what, and which behaviour is
intended. [The self-hosting guide](../docs/bots/self-hosting.md#how-it-is-locked-down) lists the
limits we already know about.
