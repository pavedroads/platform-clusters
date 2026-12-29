# Design

## Context

The demo runs in two virtual machines on one computer. On 25 December both stood behind their walls. In the first the three clusters ran, with OpenRiti v1.4.0-m.4 and its links. Two versions of an app shared 1,000 calls for each step as asked: none was lost or sent twice, and the figures held every one.

![One machine holds three clusters: one for the platform, one for development and staging, and one for production with the apps that customers use. A second machine, which no cluster can reach, takes each yes and signs a permit. The apps go on when the platform is down.](../../../docs/drawings/clusters.png)

![People reach every page through one outer door. It sends the name that begins with approve to the approval machine, and all others to the inner door. One cluster reaches another only through that inner door. No cluster can reach the approval machine, and GitHub never calls in.](../../../docs/drawings/network.png)

## Goals / Non-Goals

- **Goals:** the same objects and locks as at work.
- **Non-Goals:** thick walls between the three clusters, which share a virtual machine. A phone service or a cloud account. A port open to the internet, and so a filter for known attacks: a test plays the stranger, a program of ours each partner. How the computer is looked after (`team-platform/org/`).

## Decisions

**Two virtual machines, and k3d clusters in the first.** A k3d node has full rights on the machine below it, so the wall stands outside the clusters. Each virtual machine is a QEMU process in a container that gets `/dev/kvm` and no other right. A helper sets its network rules first, so nobody inside can change them.

**One entrance,** port 7080, with a fixed list of names. A browser takes `pavedroads.localhost` to its own computer and trusts it without a certificate. Kubernetes gets no sign-in of its own here: Platform uses SSH (`company-org/strong-accounts`), everybody else the portal and `pave`.

**The size:** about 6.5 GB for platform, 7 for production, 5.5 for non-production, 3 for the system and the stores. It just fits, because our five apps are in Node, and Java takes more. Most lines are guesses.

**Two clusters, three registrations.** For OpenRiti a secret store belongs to a registration, so development and staging share a cluster and are registered apart.

**The link gets a role of ours, and a filter.** OpenRiti's own role may read every secret. Without that right it stops, because it lists them all after each change. So a small filter answers that one question with "no such kind here".

**Flux delivers.** Cell files it only fetches: it applies a folder as one piece, so one broken file would hold up every app. A program of ours in the platform cluster, the cell maker, reads them one by one and makes OpenRiti's objects. In each cluster Flux fetches the signed package from our store. Looked at: Argo CD, whose OpenRiti module is not released.

**Kyverno is the last check,** 1.20.1 or newer, three copies in production. What a cluster needs to start is compared by digest with Kubernetes' built-in rule, so the check never blocks its own repair.

**The last check reads the app from the name of the repository,** `product-<type>-<app>`, and the build record says that name. Kyverno can't use a program of ours, so the pattern stands in the rule a second time, and a test compares both. Looked at: the list of repositories in the signed package. Then each new app would wait for a new package.

**Cilium is the app network, kgateway the gateways.** OpenRiti opens a door to all apps of an environment, so our own type opens it for named callers. A new version runs as OpenRiti's second release line, and Pave sets the shares.

**Signals** use OpenRiti's modules: Fluent Bit, OpenTelemetry Collector, Prometheus, and one small OpenSearch.

**By hand** works a small program in production that remembers the last two healthy versions, and knows the emergency keys from the signed package. A mark keeps the link away from the cell until both agree.

**Zot is our own store of images,** beside the clusters. A small program brings each image of ours with its proofs. The approval service, which takes each yes, brings the permits. Copies of data go to a file store beside it.

**The key for permits sits in OpenBao on the approval machine.** At work the company's cloud key service does this. Looked at: a private GitHub repository. But the permit is the lock for the day somebody gets into GitHub.

**An alarm is a GitHub issue.** GitHub's app shows it on a phone. The check on the approval machine asks Prometheus which alarms ring, and opens each as our GitHub App `approval`. An invented person gets no `@`: on GitHub a stranger may have that name. One alarm for each cluster always rings, so that a silence shows. A phone service would wake people.

## Risks / Trade-offs

- [It does not fit into 22 GB] → fewer apps at a time, then one node for production.
- [One of the two open proofs fails] → `tasks.md` has a second way for each.
- [Somebody holds the platform cluster] → they start nothing of their own, read no secret and delete no data, but they can stop every app, and change settings and doors.
- [Somebody holds the computer, or may start containers on it] → they hold the keys too: its own chip, or a person, opens them at each start. A stolen disk alone opens none.
- [Two repositories with one app in their names, such as `product-api-loyalty` and `product-web-loyalty`] → the last check takes both for loyalty. But our store brings nothing of a repository that `company-org` does not name, and nothing for loyalty while `company-org` names two.
- [Somebody with an owner's rights gives the name of an app's repository to a new one] → the last check takes its images for that app. It compares the name of the repository, and not the number that GitHub gave it. In production each of them still needs a yes.
- [GitHub or the computer is down] → no alarm in the demo. A lost disk takes the copies too.
- [Ending an app in OpenRiti deletes its database] → the link has no right to. Production deletes it when its time is over.

## Not tried yet

- An app that ends over the narrow link while its database stays: proof 3. The link itself works in both clusters with apps since 25 December 2026.
- The rest of the last check: proof 4. On 25 December 2026 we tried 29 cases in production and in staging, and each came out right. A few cases are left, and then all of them once more with the internet off. We run Kyverno 1.20.1 as a candidate.
- Cilium's proof of both sides, beta as we remember.
- The store for images: that it refuses to change or delete. And a copy whose time is over: that it goes by itself. The store for the copies of run records refused both on 25 December 2026, for Pave and for the administrator.
- The key service opened by two halves of one password.
